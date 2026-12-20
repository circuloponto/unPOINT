// Captures raw input channels and posts them to the main thread as Float32 chunks.
class RecorderProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length > 0 && input[0].length > 0) {
      const chunks = input.slice(0, 2).map((ch) => ch.slice());
      this.port.postMessage(chunks, chunks.map((c) => c.buffer));
    }
    return true;
  }
}
registerProcessor('recorder-processor', RecorderProcessor);
