// Pack the artist's eight complete grips once. Source panels are registered
// to the cuff, not the moving bottle. Never separate the hand from the glass.
use std::{
    env,
    fs::File,
    io::{BufReader, BufWriter},
    path::PathBuf,
};

fn main() {
    println!("cargo:rustc-check-cfg=cfg(site_preview)");
    let path = "src/ui/sip-strip.png";
    println!("cargo:rerun-if-changed={path}");
    println!("cargo:rerun-if-changed=build.rs");
    let mut reader = png::Decoder::new(BufReader::new(File::open(path).unwrap()))
        .read_info()
        .unwrap();
    let mut src = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut src).unwrap();
    let channels = info.color_type.samples();
    assert_eq!((info.width, info.height), (1789, 277));
    assert!(channels == 3 || channels == 4);

    const W: usize = 196;
    const H: usize = 277;
    let mut atlas = vec![0u8; 8 * W * H * 4];
    for (frame, left) in [5, 231, 457, 683, 909, 1135, 1361, 1587]
        .into_iter()
        .enumerate()
    {
        let pixel = |x: usize, y: usize| {
            let offset = (y * 1789 + left + x) * channels;
            &src[offset..offset + 3]
        };
        // Remove the dark surround without punching holes in the black
        // sleeve, palm, label, or neck. The cuff exits at bottom left.
        let mut exterior = vec![false; W * H];
        let mut stack = vec![(0, 0)];
        while let Some((x, y)) = stack.pop() {
            if x >= W || y >= H || exterior[y * W + x] || pixel(x, y)[0] > 58 {
                continue;
            }
            exterior[y * W + x] = true;
            stack.extend([
                (x.wrapping_sub(1), y),
                (x + 1, y),
                (x, y.wrapping_sub(1)),
                (x, y + 1),
            ]);
        }
        for y in 0..H {
            for x in 0..W {
                let p = pixel(x, y);
                let dst = ((y * 8 + frame) * W + x) * 4;
                if exterior[y * W + x] && !(x < 28 && y > 240) {
                    continue;
                }
                let rgb = if p[0] < 22 {
                    [7, 7, 9]
                } else {
                    [p[0] & 248, p[1] & 248, p[2] & 248]
                };
                atlas[dst..dst + 3].copy_from_slice(&rgb);
                atlas[dst + 3] = 255;
            }
        }
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("sip-atlas.png");
    let mut encoder = png::Encoder::new(
        BufWriter::new(File::create(out).unwrap()),
        (8 * W) as u32,
        H as u32,
    );
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&atlas)
        .unwrap();
}
