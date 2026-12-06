/** What the program player needs from the audio engine (A/V sync + transport). */
import type { Flicks, Sequence } from "@apex/contract";

export interface AudioDriver {
  /** Begin output at timeline time t and rate (sample-exact from the next render quantum). */
  start(t: Flicks, rate: number): void;
  /** Stop output (keeps buffers; start() resumes instantly). */
  stop(): void;
  /**
   * Timeline time the listener is hearing right now (output latency compensated),
   * or null when audio isn't running. The video clock follows this.
   */
  heardTime(): Flicks | null;
  setSequence(seq: Sequence | null): void;
  setMasterVolume(gain: number): void;
  /** Output sample rate (the mix rate). */
  readonly sampleRate: number;
  /** Mix a timeline range offline (export), waiting for PCM so nothing drops. */
  mixRange(seq: Sequence, start: Flicks, end: Flicks, onBlock: (l: Float32Array, r: Float32Array, n: number) => Promise<void> | void, isCancelled: () => boolean): Promise<void>;
  dispose(): void;
}
