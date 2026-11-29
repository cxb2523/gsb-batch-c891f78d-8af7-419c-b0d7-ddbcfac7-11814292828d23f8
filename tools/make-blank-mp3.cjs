// Local dev helper: creates a tiny, valid-but-silent MP3 file (tests-assets/blank.mp3)
// so the QUnit/puppeteer suite has a media source without fetching external binaries.
// Generates silent MPEG-1 Layer III, 44.1kHz, 128kbps frames. An empty (zeroed)
// frame decodes to silence in browsers.
const fs = require('fs');
const path = require('path');

const outDir = path.resolve(__dirname, '..', 'tests-assets');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'blank.mp3');

// MPEG1 Layer3 128kbps 44100Hz, padding=0 -> frame size 417 bytes, 1152 samples/frame
const FRAME_SIZE = 417;
// The existing QUnit suite seeks up to ~1m42s, so provide ~115s of silence.
const SAMPLE_RATE = 44100;
const SAMPLES_PER_FRAME = 1152;
const TARGET_SECONDS = 115;
const FRAMES = Math.ceil((TARGET_SECONDS * SAMPLE_RATE) / SAMPLES_PER_FRAME);

// Header: 0xFFFB9004
// 0xFFFB = sync 11 bits, MPEG1 (11), Layer III (01), no CRC (1)
// 0x90   = bitrate index 9 (128k), samplerate index 0 (44.1k), no padding, private 0
// 0x04   = channel mode stereo(11)-> wait compute: 0x04 => 0000 0100
// channel mode bits = 00 (stereo), mode extension 00, copyright 0, original 1, emphasis 00
const header = Buffer.from([0xff, 0xfb, 0x90, 0x04]);

const frames = [];
for (let i = 0; i < FRAMES; i += 1) {
	const frame = Buffer.alloc(FRAME_SIZE, 0);
	header.copy(frame, 0);
	frames.push(frame);
}
// ID3v2.3 header (optional, harmless) skipped to keep it minimal.
fs.writeFileSync(outFile, Buffer.concat(frames));
console.log(`${outFile} written (${FRAME_SIZE * FRAMES} bytes, ${FRAMES} frames)`);
