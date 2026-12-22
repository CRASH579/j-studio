// Encodes channels of Float32 samples as a 32-bit IEEE-float WAV.
// Float, not 16-bit PCM, so samples above 1.0 survive and clipping stays measurable.
export function encodeWavFloat32(channels, sampleRate) {
  const numChannels = channels.length;
  const frames = channels[0].length;
  if (channels.some((channel) => channel.length !== frames)) throw new Error('channels differ in length');

  const dataBytes = frames * numChannels * 4;
  const view = new DataView(new ArrayBuffer(46 + dataBytes));
  const ascii = (offset, text) => [...text].forEach((ch, i) => view.setUint8(offset + i, ch.charCodeAt(0)));

  ascii(0, 'RIFF');
  view.setUint32(4, 38 + dataBytes, true);
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 18, true); // fmt chunk size (non-PCM formats carry cbSize)
  view.setUint16(20, 3, true); // WAVE_FORMAT_IEEE_FLOAT
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 4, true); // byte rate
  view.setUint16(32, numChannels * 4, true); // block align
  view.setUint16(34, 32, true); // bits per sample
  view.setUint16(36, 0, true); // cbSize
  ascii(38, 'data');
  view.setUint32(42, dataBytes, true);

  let offset = 46;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numChannels; c++) {
      view.setFloat32(offset, channels[c][i], true);
      offset += 4;
    }
  }
  return view.buffer;
}
