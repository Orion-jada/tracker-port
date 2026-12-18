use super::{Error, Media, Timestamp};
use std::ffi::{CStr, CString, c_char, c_void};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::ptr::NonNull;

unsafe extern "C" {
    fn tp_open(
        path: *const c_char,
        width: *mut u32,
        height: *mut u32,
        error: *mut c_char,
    ) -> *mut c_void;
    fn tp_close(handle: *mut c_void);
    fn tp_iphone_clock(handle: *mut c_void, times: *mut f64, capacity: usize) -> usize;
    fn tp_next_time(handle: *mut c_void, ticks: *mut i64, scale: *mut i32) -> i32;
    fn tp_read(
        handle: *mut c_void,
        ticks: i64,
        scale: i32,
        skip: i32,
        start_ticks: i64,
        start_scale: i32,
        dst: *mut u8,
        length: usize,
        error: *mut c_char,
    ) -> i32;
}

type Message = [c_char; 512];
fn video_error(message: &Message) -> Error {
    // SAFETY: reader.m uses strlcpy with the same buffer size on every error.
    let s = unsafe { CStr::from_ptr(message.as_ptr()) };
    Error::Video(s.to_string_lossy().into_owned())
}

pub(super) struct Handle(NonNull<c_void>);

impl Handle {
    pub fn open(path: &Path) -> Result<(Self, Media), Error> {
        let path = CString::new(path.as_os_str().as_bytes())
            .map_err(|_| Error::Video("invalid file name".into()))?;
        let (mut width, mut height) = (0, 0);
        let mut error: Message = [0; 512];
        // SAFETY: path and out parameters live for the call. Non-null returns
        // carry a retained TPReader, exclusively owned by Handle until Drop.
        let raw = unsafe { tp_open(path.as_ptr(), &mut width, &mut height, error.as_mut_ptr()) };
        let handle = Self(NonNull::new(raw).ok_or_else(|| video_error(&error))?);
        let mut timestamps = Vec::new();
        loop {
            let mut time = Timestamp { ticks: 0, scale: 0 };
            // SAFETY: the reader is live and both output parameters are valid.
            match unsafe { tp_next_time(handle.0.as_ptr(), &mut time.ticks, &mut time.scale) } {
                0 => break,
                1 => timestamps.push(time),
                _ => return Err(Error::Video("invalid presentation timestamp".into())),
            }
        }
        let media = Media {
            width,
            height,
            timestamps,
        };
        media.validate()?;
        Ok((handle, media))
    }

    pub fn iphone_clock(&self, frames: usize) -> Vec<f64> {
        // Bound the optional metadata pass, including on malformed movies.
        let mut times = vec![0.; frames.saturating_mul(10).min(2_000_000)];
        // SAFETY: the handle is live and the shim writes at most len entries.
        let count = unsafe { tp_iphone_clock(self.0.as_ptr(), times.as_mut_ptr(), times.len()) };
        times.truncate(count);
        times
    }

    pub fn decode(
        &mut self,
        pts: Timestamp,
        skip: Option<u8>,
        preroll: Timestamp,
        pixels: &mut [u8],
    ) -> Result<(), Error> {
        let mut error: Message = [0; 512];
        // SAFETY: the shim checks the destination length before copying and
        // releases its pixel lock before return. It never retains these slices.
        let mut read = |start: Timestamp| unsafe {
            tp_read(
                self.0.as_ptr(),
                pts.ticks,
                pts.scale,
                skip.map_or(-1, i32::from),
                start.ticks,
                start.scale,
                pixels.as_mut_ptr(),
                pixels.len(),
                error.as_mut_ptr(),
            )
        };
        let mut status = read(pts);
        // Only a timestamp mismatch on an independent seek merits preroll.
        // Sequential mismatches are handled by the caller's direct seek.
        if status == -2 && skip.is_none() && preroll != pts {
            status = read(preroll);
        }
        if status == 0 {
            Ok(())
        } else {
            Err(video_error(&error))
        }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: only this Handle owns the +1 retain from tp_open.
        unsafe { tp_close(self.0.as_ptr()) };
    }
}
