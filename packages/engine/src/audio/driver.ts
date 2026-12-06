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
  dispose(): void;
}
