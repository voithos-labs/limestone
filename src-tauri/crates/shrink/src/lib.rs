use std::io::Cursor;

use fast_image_resize::{FilterType, ResizeAlg, ResizeOptions, Resizer};
use image::codecs::jpeg::JpegEncoder;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};

type Failure = Box<dyn std::error::Error + Send + Sync>;

pub fn shrink(bytes: Vec<u8>, ext: String, max: u32) -> Result<(Vec<u8>, String), Failure> {
    let mut decoder = ImageReader::new(Cursor::new(&bytes))
        .with_guessed_format()?
        .into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)?;
    let edge = img.width().max(img.height());
    if edge <= max && orientation == Orientation::NoTransforms {
        return Ok((bytes, ext));
    }
    if edge > max {
        let scale = |side: u32| {
            let side = f64::from(side) * f64::from(max) / f64::from(edge);
            (side.round() as u32).max(1)
        };
        let mut small = DynamicImage::new(scale(img.width()), scale(img.height()), img.color());
        let options =
            ResizeOptions::new().resize_alg(ResizeAlg::Convolution(FilterType::CatmullRom));
        Resizer::new().resize(&img, &mut small, &options)?;
        img = small;
    }
    img.apply_orientation(orientation);
    let mut out = Cursor::new(Vec::new());
    if img.color().has_alpha() {
        img.write_to(&mut out, ImageFormat::Png)?;
        Ok((out.into_inner(), "png".to_string()))
    } else {
        img.to_rgb8()
            .write_with_encoder(JpegEncoder::new_with_quality(&mut out, 92))?;
        Ok((out.into_inner(), "jpg".to_string()))
    }
}
