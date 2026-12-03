use sha2::{Digest, Sha512};

const WORDS: usize = 624;
const OFFSET: usize = 397;

/// The original game seeds MT19937 with a string plus its SHA-512 digest.
/// Keeping that stream preserves existing daily supply draws and upgrade odds.
pub struct LegacyRandom {
    state: [u32; WORDS],
    index: usize,
}

impl LegacyRandom {
    pub fn new(seed: &str) -> Self {
        let bytes: Vec<_> = seed
            .bytes()
            .chain(Sha512::digest(seed.as_bytes()))
            .collect();
        let key: Vec<u32> = bytes
            .rchunks(4)
            .map(|chunk| {
                chunk
                    .iter()
                    .fold(0u32, |value, byte| (value << 8) | u32::from(*byte))
            })
            .collect();
        let mut state = [0u32; WORDS];
        state[0] = 19_650_218;
        for index in 1..WORDS {
            let previous = state[index - 1];
            state[index] = (previous ^ (previous >> 30))
                .wrapping_mul(1_812_433_253)
                .wrapping_add(index as u32);
        }
        let (mut i, mut j) = (1, 0);
        for _ in 0..WORDS.max(key.len()) {
            let previous = state[i - 1];
            state[i] = (state[i] ^ (previous ^ (previous >> 30)).wrapping_mul(1_664_525))
                .wrapping_add(key[j])
                .wrapping_add(j as u32);
            i += 1;
            j = (j + 1) % key.len();
            if i == WORDS {
                state[0] = state[WORDS - 1];
                i = 1;
            }
        }
        for _ in 1..WORDS {
            let previous = state[i - 1];
            state[i] = (state[i] ^ (previous ^ (previous >> 30)).wrapping_mul(1_566_083_941))
                .wrapping_sub(i as u32);
            i += 1;
            if i == WORDS {
                state[0] = state[WORDS - 1];
                i = 1;
            }
        }
        state[0] = 0x8000_0000;
        Self {
            state,
            index: WORDS,
        }
    }

    fn word(&mut self) -> u32 {
        if self.index == WORDS {
            for index in 0..WORDS {
                let merged = (self.state[index] & 0x8000_0000)
                    | (self.state[(index + 1) % WORDS] & 0x7fff_ffff);
                self.state[index] = self.state[(index + OFFSET) % WORDS]
                    ^ (merged >> 1)
                    ^ if merged & 1 != 0 { 0x9908_b0df } else { 0 };
            }
            self.index = 0;
        }
        let mut value = self.state[self.index];
        self.index += 1;
        value ^= value >> 11;
        value ^= (value << 7) & 0x9d2c_5680;
        value ^= (value << 15) & 0xefc6_0000;
        value ^ (value >> 18)
    }

    pub fn below(&mut self, upper: u32) -> u32 {
        let shift = upper.leading_zeros();
        loop {
            let draw = self.word() >> shift;
            if draw < upper {
                return draw;
            }
        }
    }

    pub fn fraction(&mut self) -> f64 {
        let a = u64::from(self.word() >> 5);
        let b = u64::from(self.word() >> 6);
        ((a << 26) | b) as f64 / 9_007_199_254_740_992.
    }
}
