// Sub Everything — AudioWorkletProcessor for zero-warning PCM audio capture (replaces deprecated ScriptProcessorNode)
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(4096);
    this._offset = 0;
  }

  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || !channel.length) return true;

    let i = 0;
    while (i < channel.length) {
      const space = this._buf.length - this._offset;
      const take = Math.min(space, channel.length - i);
      this._buf.set(channel.subarray(i, i + take), this._offset);
      this._offset += take;
      i += take;

      if (this._offset >= this._buf.length) {
        const out = this._buf;
        this._buf = new Float32Array(4096);
        this._offset = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor);
