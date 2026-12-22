import { defineConfig } from 'vite';
import bundleAudioWorkletPlugin from 'vite-plugin-bundle-audioworklet';
import { m0Recorder } from './dev/m0-recorder.js';

export default defineConfig({
  plugins: [bundleAudioWorkletPlugin(), m0Recorder()],
  clearScreen: false,
  server: { port: 5173, strictPort: true, fs: { allow: ['.', '../strudel'] } },
});
