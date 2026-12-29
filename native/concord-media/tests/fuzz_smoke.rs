use concord_media::fuzz_entry::{
    fuzz_av1_parser, fuzz_decrypt_dispatch, fuzz_h264_parser, fuzz_whole_frame_decrypt,
};

struct Xorshift64(u64);

impl Xorshift64 {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 {
            0x9e37_79b9_7f4a_7c15
        } else {
            seed
        })
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn next_usize(&mut self, max_exclusive: usize) -> usize {
        if max_exclusive == 0 {
            return 0;
        }
        (self.next_u64() as usize) % max_exclusive
    }
}

fn corpus() -> Vec<Vec<u8>> {
    vec![
        vec![],
        vec![0x00],
        vec![0x12, 0x00],
        // Valid-ish AV1 TD + SeqHdr + Frame
        vec![0x12, 0x00, 0x0a, 0x02, 0xaa, 0xbb, 0x32, 0x04, 1, 2, 3, 4],
        // AV1 with extension + mini-header magic
        vec![
            0x36, 0xa8, 24, 0xde, 0xad, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 0, 0, 0, 0, 0, 1, 6,
            4, 0, 0,
        ],
        // H.264 4B start code + IDR
        vec![0x00, 0x00, 0x00, 0x01, 0x65, 0xb8, 0x91, 0xa2, 0xb3],
        // H.264 3B start code + SPS + IDR + stuffing
        vec![
            0x00, 0x00, 0x01, 0x67, 0x42, 0x80, 0x1f, 0x00, 0x00, 0x01, 0x65, 0xb8, 0xde, 0xad,
            0x00, 0x00, 0x03, 0x01,
        ],
        // Whole-frame v6 magic-terminated 40B
        {
            let mut v = vec![0x42u8; 40];
            v[0] = 0x01;
            v[19 + 17] = 6;
            v[20 + 17] = 1;
            v[38] = 0xde;
            v[39] = 0xad;
            v
        },
        // Oversized LEB128
        vec![0x32, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01],
    ]
}

fn mutate(rng: &mut Xorshift64, seed: &[u8]) -> Vec<u8> {
    let mut buf = seed.to_vec();
    let ops = 1 + rng.next_usize(4);
    for _ in 0..ops {
        match rng.next_usize(5) {
            0 if !buf.is_empty() => {
                // Bit flip
                let idx = rng.next_usize(buf.len());
                buf[idx] ^= 1u8 << (rng.next_u64() & 7);
            }
            1 if !buf.is_empty() => {
                // Byte overwrite
                let idx = rng.next_usize(buf.len());
                buf[idx] = (rng.next_u64() & 0xff) as u8;
            }
            2 if buf.len() < 512 => {
                // Insert random byte
                let idx = rng.next_usize(buf.len() + 1);
                let val = (rng.next_u64() & 0xff) as u8;
                buf.insert(idx, val);
            }
            3 if !buf.is_empty() => {
                // Truncate / delete
                let idx = rng.next_usize(buf.len());
                buf.remove(idx);
            }
            _ if buf.len() < 512 => {
                // Append interesting boundary bytes (0x00, 0x01, 0x03, 0xde, 0xad, 0xff)
                const INTERESTING: [u8; 6] = [0x00, 0x01, 0x03, 0xde, 0xad, 0xff];
                let b = INTERESTING[rng.next_usize(INTERESTING.len())];
                buf.push(b);
            }
            _ => {}
        }
    }
    buf
}

fn run_fuzz_smoke(iterations_per_target: usize) {
    let seeds = corpus();
    let mut rng = Xorshift64::new(0x00c0_01d0_f00d_cafe);

    for seed in &seeds {
        fuzz_av1_parser(seed);
        fuzz_h264_parser(seed);
        fuzz_whole_frame_decrypt(seed);
        fuzz_decrypt_dispatch(seed);
    }

    for i in 0..iterations_per_target {
        let base = &seeds[i % seeds.len()];
        let mutated = mutate(&mut rng, base);

        fuzz_av1_parser(&mutated);
        fuzz_h264_parser(&mutated);
        fuzz_whole_frame_decrypt(&mutated);

        // Prepend scheme byte sweep (0..=7, 255) for dispatch coverage.
        let mut dispatch_buf = Vec::with_capacity(mutated.len() + 1);
        let scheme = match i % 10 {
            s @ 0..=7 => s as u8,
            8 => 255,
            _ => (rng.next_u64() & 0xff) as u8,
        };
        dispatch_buf.push(scheme);
        dispatch_buf.extend_from_slice(&mutated);
        fuzz_decrypt_dispatch(&dispatch_buf);
    }
}

#[test]
fn fuzz_smoke_fast() {
    run_fuzz_smoke(500);
}

#[test]
#[ignore = "extended fuzz-smoke target for CI (25,000 iterations/target)"]
fn fuzz_smoke_extended() {
    run_fuzz_smoke(25_000);
}
