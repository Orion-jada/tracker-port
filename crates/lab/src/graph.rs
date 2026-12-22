//! Save a graph rendered by the WebView. The native picker owns the destination.
use crate::{Document, Error, Result, atomic_write};
use serde::Deserialize;
use std::{io::Cursor, path::Path};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    Png,
    Svg,
}

impl ImageFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Svg => "svg",
        }
    }
    pub fn suggested_name(self, name: &str) -> String {
        let name = name.trim();
        let safe = if name.is_empty()
            || name.starts_with('.')
            || name.contains(['/', '\\', ':'])
            || name.chars().any(char::is_control)
            || name.len() > 200
        {
            "Graph"
        } else {
            name
        };
        let stem = Path::new(safe)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Graph");
        format!("{stem}.{}", self.extension())
    }
}

pub struct GraphImage {
    format: ImageFormat,
    bytes: Vec<u8>,
}

impl GraphImage {
    pub fn new(format: ImageFormat, bytes: Vec<u8>) -> Result<Self> {
        if bytes.is_empty() || bytes.len() > 16 * 1024 * 1024 {
            return Err(Error::Invalid("choose a graph up to 16 MiB"));
        }
        match format {
            ImageFormat::Png => check_png(&bytes)?,
            ImageFormat::Svg => check_svg(&bytes)?,
        }
        Ok(Self { format, bytes })
    }
}

fn check_png(bytes: &[u8]) -> Result<()> {
    let invalid = || Error::Invalid("expected a complete static PNG graph");
    let mut reader = png::Decoder::new(Cursor::new(bytes))
        .read_info()
        .map_err(|_| invalid())?;
    let info = reader.info();
    if info.animation_control.is_some()
        || u64::from(info.width) * u64::from(info.height) > 32_000_000
    {
        return Err(invalid());
    }
    while reader.next_row().map_err(|_| invalid())?.is_some() {}
    reader.finish().map_err(|_| invalid())?;
    Ok(())
}

/// `url(#id)` names a shape in the same file and cannot load anything.
fn local_reference(value: &str) -> bool {
    value
        .strip_prefix("url(#")
        .and_then(|v| v.strip_suffix(')'))
        .is_some_and(|id| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
}

// Accept the graph renderer's static shapes and text only. Reject scripts,
// external references and active markup even inside otherwise valid SVG.
fn check_svg(bytes: &[u8]) -> Result<()> {
    let invalid = || Error::Invalid("expected a self-contained SVG graph");
    let text = std::str::from_utf8(bytes).map_err(|_| invalid())?;
    let tree = roxmltree::Document::parse_with_options(
        text,
        roxmltree::ParsingOptions {
            allow_dtd: false,
            nodes_limit: 200_000,
            ..Default::default()
        },
    )
    .map_err(|_| invalid())?;
    const SVG: &str = "http://www.w3.org/2000/svg";
    if !tree.root_element().has_tag_name((SVG, "svg")) {
        return Err(invalid());
    }
    for node in tree.descendants() {
        if node.is_pi() {
            return Err(invalid());
        }
        if !node.is_element() {
            continue;
        }
        if node.tag_name().namespace() != Some(SVG)
            || !matches!(
                node.tag_name().name(),
                "svg"
                    | "g"
                    | "text"
                    | "tspan"
                    | "line"
                    | "circle"
                    | "ellipse"
                    | "rect"
                    | "path"
                    | "polyline"
                    | "polygon"
                    | "title"
                    | "desc"
                    | "defs"
                    | "clipPath"
            )
        {
            return Err(invalid());
        }
        for attr in node.attributes() {
            let val = attr.value();
            if attr.namespace().is_some()
                || attr.name().starts_with("on")
                || matches!(attr.name(), "href" | "src")
                || (attr.name() == "style"
                    && val.trim_end_matches(';') != "font-variant-numeric: tabular-nums")
                || (val.to_ascii_lowercase().contains("url(")
                    && !(attr.name() == "clip-path" && local_reference(val)))
                || val.contains('\\')
            {
                return Err(invalid());
            }
        }
    }
    Ok(())
}

impl Document {
    pub fn export_image(&self, image: &GraphImage, path: &Path, replace: bool) -> Result<()> {
        self.guard_output(path, false)?;
        if !crate::tracker::extension(path, image.format.extension()) {
            return Err(Error::Invalid(
                "filename extension must match the selected graph format",
            ));
        }
        atomic_write(path, &image.bytes, replace)
    }
}
