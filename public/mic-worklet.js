// 把麦克风的浮点采样攒成 20ms 一帧的 16 位 PCM，连同这一帧的音量一起发回主线程。
class MicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(320); // 16kHz × 20ms
    this.n = 0;
    this.sq = 0;
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.sq += s * s;
      this.frame[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.frame.length) {
        const pcm = this.frame.buffer.slice(0);
        this.port.postMessage({ pcm, rms: Math.sqrt(this.sq / this.n) }, [pcm]);
        this.n = 0;
        this.sq = 0;
      }
    }
    return true;
  }
}
registerProcessor("mic-capture", MicCapture);
