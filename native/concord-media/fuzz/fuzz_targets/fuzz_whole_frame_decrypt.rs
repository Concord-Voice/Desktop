#![no_main]

use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    concord_media::fuzz_entry::fuzz_whole_frame_decrypt(data);
});
