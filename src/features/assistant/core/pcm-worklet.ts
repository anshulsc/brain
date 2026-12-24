declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

class BrainPcmProcessor extends AudioWorkletProcessor {
  private pending = new Float32Array(2048);
  private offset = 0;
  private energy = 0;

  process(inputs: Float32Array[][]): boolean {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const sample of samples) {
      this.pending[this.offset] = sample;
      this.energy += sample * sample;
      this.offset += 1;
      if (this.offset === this.pending.length) this.flush();
    }
    return true;
  }

  private flush(): void {
    const bytes = new Uint8Array(this.pending.length * 2);
    const view = new DataView(bytes.buffer);
    this.pending.forEach((sample, index) => {
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    });
    this.port.postMessage({ pcm: bytes.buffer, level: Math.sqrt(this.energy / this.pending.length) }, [bytes.buffer]);
    this.offset = 0;
    this.energy = 0;
  }
}

registerProcessor('brain-pcm', BrainPcmProcessor);
