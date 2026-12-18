// Synchronous local-file adapter. Call from a dedicated worker, never the UI thread.
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <Accelerate/Accelerate.h>

@interface TPReader : NSObject
@property(nonatomic, strong) AVURLAsset *asset;
@property(nonatomic, strong) AVAssetTrack *track;
@property(nonatomic, strong) AVSampleCursor *cursor;
@property(nonatomic, strong) NSEnumerator<AVAssetTrackSegment *> *segments;
@property(nonatomic) CMTimeMapping mapping;
@property(nonatomic, strong) AVAssetReader *reader;
@property(nonatomic, strong) AVAssetReaderTrackOutput *output;
@property(nonatomic) uint32_t width, height;
@property(nonatomic) int a, b, c, d;
@end
@implementation TPReader
@end

static int fail(char *error, NSString *message) {
    strlcpy(error, (message ?: @"Video reader error").UTF8String, 512);
    return -1;
}

// Standard camera transforms are rotations and reflections of the pixel grid.
// Reject arbitrary resizing or shear rather than misplacing measurements.
void *tp_open(const char *path, uint32_t *width, uint32_t *height, char *error) {
    @autoreleasepool {
        TPReader *s = [TPReader new];
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
        s.asset = [AVURLAsset URLAssetWithURL:url options:@{AVURLAssetPreferPreciseDurationAndTimingKey:@YES}];
        if (@available(macOS 12.0, *)) {
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            [s.asset loadTracksWithMediaType:AVMediaTypeVideo completionHandler:^(NSArray<AVAssetTrack *> *tracks, NSError *err) {
                if (!err) s.track = tracks.firstObject;
                dispatch_semaphore_signal(done);
            }];
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 30*NSEC_PER_SEC))) {
                fail(error, @"Timed out loading tracks"); return NULL;
            }
        } else {
            // macOS 11 lacks the asynchronous selector.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            s.track = [s.asset tracksWithMediaType:AVMediaTypeVideo].firstObject;
#pragma clang diagnostic pop
        }
        if (!s.track || !s.track.canProvideSampleCursors) {
            fail(error, @"No video track with frame-level timing");
            return NULL;
        }
        s.segments = s.track.segments.objectEnumerator;
        CGSize size = s.track.naturalSize;
        if (!(size.width >= 1 && size.height >= 1 && size.width <= 16384 && size.height <= 16384)) {
            fail(error, @"Unsupported video dimensions"); return NULL;
        }
        s.width = (uint32_t)size.width;
        s.height = (uint32_t)size.height;
        CGAffineTransform m = s.track.preferredTransform;
        if (!(fabs(m.a)<=1.00001 && fabs(m.b)<=1.00001 && fabs(m.c)<=1.00001 && fabs(m.d)<=1.00001)) {
            fail(error, @"Invalid video transform"); return NULL;
        }
        s.a = lround(m.a); s.b = lround(m.b); s.c = lround(m.c); s.d = lround(m.d);
        if (fabs(m.a-s.a)>1e-5 || fabs(m.b-s.b)>1e-5 || fabs(m.c-s.c)>1e-5 || fabs(m.d-s.d)>1e-5
            || abs(s.a)+abs(s.b)!=1 || abs(s.c)+abs(s.d)!=1 || abs(s.a)+abs(s.c)!=1) {
            fail(error, @"Unsupported video transform"); return NULL;
        }
        *width = s.a ? s.width : s.height;
        *height = s.a ? s.height : s.width;
        return (__bridge_retained void *)s;
    }
}

void tp_close(void *handle) {
    @autoreleasepool {
        TPReader *s = CFBridgingRelease(handle);
        [s.reader cancelReading];
    }
}

// Some iPhone exports flatten a speed ramp to a constant video cadence
// while retaining retimed, per-camera-sample light readings. Read only
// the sample times of that specific track, never the sensor values.
size_t tp_iphone_clock(void *handle, double *times, size_t capacity) {
    @autoreleasepool {
        TPReader *s = (__bridge TPReader *)handle;
        BOOL phone = NO, rendered = NO;
        for (AVMetadataItem *item in s.asset.metadata) {
            if ([item.identifier isEqual:@"mdta/com.apple.quicktime.model"])
                phone = [item.stringValue hasPrefix:@"iPhone"];
            if ([item.identifier isEqual:@"mdta/com.apple.quicktime.full-frame-rate-playback-intent"])
                rendered = [item.stringValue isEqual:@"0"];
        }
        if (!phone || !rendered || s.track.segments.count != 1) return 0;
        for (AVAssetTrack *track in s.asset.tracks) {
            if (![track.mediaType isEqual:AVMediaTypeMetadata] || !track.canProvideSampleCursors ||
                track.segments.count != 1 || track.formatDescriptions.count != 1) continue;
            CMFormatDescriptionRef desc = (__bridge CMFormatDescriptionRef)track.formatDescriptions.firstObject;
            NSArray *keys = (__bridge NSArray *)CMMetadataFormatDescriptionGetIdentifiers(desc);
            if (keys.count != 1 || ![keys containsObject:@"mdta/com.apple.quicktime.scene-illuminance"]) continue;
            CMTimeMapping m = track.segments.firstObject.timeMapping;
            if (!CMTIMERANGE_IS_VALID(m.source) || !CMTIMERANGE_IS_VALID(m.target) ||
                CMTimeCompare(m.source.duration, m.target.duration) != 0) return 0;
            AVSampleCursor *cursor = [track makeSampleCursorWithPresentationTimeStamp:m.source.start];
            if (!cursor) return 0;
            size_t count = 0;
            do {
                CMTime t = cursor.presentationTimeStamp;
                if (!CMTIME_IS_NUMERIC(t) || count == capacity) return 0;
                if (CMTimeCompare(t, CMTimeRangeGetEnd(m.source)) >= 0) break;
                times[count++] = CMTimeGetSeconds(CMTimeMapTimeFromRangeToRange(t, m.source, m.target));
            } while ([cursor stepInPresentationOrderByCount:1] == 1);
            return count;
        }
        return 0;
    }
}

int tp_next_time(void *handle, int64_t *ticks, int32_t *scale) {
    @autoreleasepool {
        TPReader *s = (__bridge TPReader *)handle;
        // AVSampleCursor uses the underlying media timeline. AVAssetReader
        // presents the edited track timeline, including any initial B-frame offset.
        for (;;) {
            if (!s.cursor) {
                AVAssetTrackSegment *segment = s.segments.nextObject;
                if (!segment) return 0;
                if (segment.empty) continue;
                s.mapping = segment.timeMapping;
                s.cursor = [s.track makeSampleCursorWithPresentationTimeStamp:s.mapping.source.start];
                if (!s.cursor) return -1;
            }
            CMTime source = s.cursor.presentationTimeStamp;
            if (!CMTIME_IS_NUMERIC(source)) return -1;
            CMTimeMapping m = s.mapping;
            if (CMTimeCompare(source, CMTimeRangeGetEnd(m.source)) >= 0) {
                s.cursor = nil;
                continue;
            }
            if ([s.cursor stepInPresentationOrderByCount:1] != 1) s.cursor = nil;
            if (CMTimeCompare(source, m.source.start)<0) continue;
            CMTime t = CMTimeMapTimeFromRangeToRange(source, m.source, m.target);
            if (!CMTIME_IS_NUMERIC(t) || t.epoch != 0) return -1;
            *ticks = t.value;
            *scale = t.timescale;
            return 1;
        }
    }
}

static int copy_pixels(TPReader *s, CVPixelBufferRef pixels, uint8_t *dst, size_t len, char *error) {
    const size_t w = s.width, h = s.height;
    if (!pixels || CVPixelBufferGetWidth(pixels)!=w || CVPixelBufferGetHeight(pixels)!=h
        || CVPixelBufferGetPixelFormatType(pixels)!=kCVPixelFormatType_32BGRA || len!=4*w*h) {
        return fail(error, @"Decoded dimensions or format differ from the track");
    }
    if (CVPixelBufferLockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly)!=kCVReturnSuccess)
        return fail(error, @"Could not lock video pixels");
    const uint8_t *base = CVPixelBufferGetBaseAddress(pixels);
    const size_t stride = CVPixelBufferGetBytesPerRow(pixels);
    if (!base || stride < w*4) {
        CVPixelBufferUnlockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);
        return fail(error, @"Inaccessible video pixels");
    }
    const int a = s.a, b = s.b, c = s.c, d = s.d;
    // vImage rotates all four bytes together. It preserves BGRA channel order
    // and handles padded input rows without a second full-sized buffer.
    if ((a == 0 && b == -c) || (a == -1 && d == -1)) {
        vImage_Buffer input = { (void *)base, h, w, stride };
        vImage_Buffer output = { dst, a ? h : w, a ? w : h, (a ? w : h) * 4 };
        const uint8_t rotation = a ? kRotate180DegreesClockwise :
            (b > 0 ? kRotate90DegreesClockwise : kRotate90DegreesCounterClockwise);
        const Pixel_8888 blank = {0};
        vImage_Error result = vImageRotate90_ARGB8888(&input, &output, rotation, blank, kvImageNoFlags);
        CVPixelBufferUnlockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);
        return result == kvImageNoError ? 0 : fail(error, @"Could not rotate video pixels");
    }
    for (size_t y=0; y<h; ++y) {
        const uint8_t *row = base + y*stride;
        if (a==1 && d==1) {
            memcpy(dst + y*w*4, row, w*4);
        } else {
            for (size_t x=0; x<w; ++x) {
                size_t dx = a ? (a>0 ? x : w-1-x) : (c>0 ? y : h-1-y);
                size_t dy = d ? (d>0 ? y : h-1-y) : (b>0 ? x : w-1-x);
                memcpy(dst + (dy*(a ? w : h)+dx)*4, row+x*4, 4);
            }
        }
    }
    CVPixelBufferUnlockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);
    return 0;
}

// Keep the AVAssetReader alive for sequential requests. On a jump, let AVFoundation
// handle GOP preroll and check the returned sample time before exposing the pixels.
// Negative skip starts a new seek. Otherwise advance the current decoder,
// releasing interleaved frames without mapping or copying their pixel buffers.
int tp_read(void *handle, int64_t ticks, int32_t scale, int skip,
            int64_t start_ticks, int32_t start_scale,
            uint8_t *dst, size_t length, char *error) {
    @autoreleasepool {
        TPReader *s = (__bridge TPReader *)handle;
        CMTime desired = CMTimeMake(ticks,scale);
        if (skip < 0 || !s.reader) {
            [s.reader cancelReading];
            NSError *err = nil;
            s.reader = [AVAssetReader assetReaderWithAsset:s.asset error:&err];
            if (!s.reader) return fail(error,err.localizedDescription);
            s.reader.timeRange = CMTimeRangeMake(CMTimeMake(start_ticks,start_scale),kCMTimePositiveInfinity);
            NSDictionary *settings = @{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA)};
            s.output = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:s.track outputSettings:settings];
            s.output.alwaysCopiesSampleData = NO;
            if (![s.reader canAddOutput:s.output]) return fail(error, @"Cannot attach video decoder");
            [s.reader addOutput:s.output];
            if (![s.reader startReading]) return fail(error,s.reader.error.localizedDescription);
        } else {
            for (int i = 0; i < skip; ++i) {
                CMSampleBufferRef unused = [s.output copyNextSampleBuffer];
                if (!unused) return fail(error, @"Cannot advance to the requested frame");
                CFRelease(unused);
            }
        }
        CMSampleBufferRef frame = [s.output copyNextSampleBuffer];
        // On a retry, decode from an earlier indexed sample. Only the exact
        // requested presentation timestamp can reach the pixel buffer or cache.
        while (frame && skip < 0 && CMTimeCompare(CMSampleBufferGetPresentationTimeStamp(frame), desired) < 0) {
            CFRelease(frame);
            frame = [s.output copyNextSampleBuffer];
        }
        if (!frame) return fail(error,s.reader.error.localizedDescription ?: @"No decoded frame at requested time");
        int status;
        CMTime actual = CMSampleBufferGetPresentationTimeStamp(frame);
        if (CMTimeCompare(actual, desired)!=0) {
            fail(error, [NSString stringWithFormat:@"Requested time %.9f s, decoder returned %.9f s",
                                   CMTimeGetSeconds(desired), CMTimeGetSeconds(actual)]);
            status = -2;
        } else
            status = copy_pixels(s,CMSampleBufferGetImageBuffer(frame),dst,length,error);
        CFRelease(frame);
        return status;
    }
}
