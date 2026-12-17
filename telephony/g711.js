// G.711 telefon kodeki: μ-law (PCMU, payload 0) va A-law (PCMA, payload 8) <-> 16-bit PCM
// Telefon ovozi: 8000 Hz, mono, har 20 ms da 160 bayt.

const BIAS = 0x84;
const CLIP = 32635;

function linearToUlaw(sample) {
  let sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; exponent--, mask >>= 1);
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function ulawToLinear(u) {
  u = ~u & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = (((mantissa << 3) + BIAS) << exponent) - BIAS;
  return sign ? -sample : sample;
}

function linearToAlaw(sample) {
  let sign = (~sample >> 8) & 0x80;
  if (!sign) sample = -sample;
  if (sample > 32635) sample = 32635;
  let out;
  if (sample >= 256) {
    let exponent = 7;
    for (let mask = 0x4000; (sample & mask) === 0 && exponent > 1; exponent--, mask >>= 1);
    const mantissa = (sample >> (exponent + 3)) & 0x0f;
    out = (exponent << 4) | mantissa;
  } else {
    out = sample >> 4;
  }
  return (out ^ (sign ^ 0x55)) & 0xff;
}

function alawToLinear(a) {
  a ^= 0x55;
  let t = (a & 0x0f) << 4;
  const seg = (a & 0x70) >> 4;
  if (seg === 0) t += 8;
  else if (seg === 1) t += 0x108;
  else { t += 0x108; t <<= seg - 1; }
  return a & 0x80 ? t : -t;
}

// Tezlik uchun dekodlash jadvallari
const ULAW_TABLE = new Int16Array(256).map((_, i) => ulawToLinear(i));
const ALAW_TABLE = new Int16Array(256).map((_, i) => alawToLinear(i));

/** G.711 bayt -> Int16Array PCM */
function decode(buf, codec) {
  const table = codec === 'PCMA' ? ALAW_TABLE : ULAW_TABLE;
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = table[buf[i]];
  return out;
}

/** Int16Array PCM -> G.711 bayt */
function encode(pcm, codec) {
  const fn = codec === 'PCMA' ? linearToAlaw : linearToUlaw;
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = fn(pcm[i]);
  return out;
}

/** μ-law baytlarni A-law ga o'tkazish (ElevenLabs ulaw_8000 beradi) */
function ulawToAlawBuf(buf) {
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = linearToAlaw(ULAW_TABLE[buf[i]]);
  return out;
}

const SILENCE = { PCMU: 0xff, PCMA: 0xd5 };

module.exports = { decode, encode, ulawToAlawBuf, SILENCE };
