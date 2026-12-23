import type { Tempo } from "./tempo.js";

export class Clock {
    private anchorTime = 0;
    private anchorReal = 0;
    paused = true;

    constructor(public tempo: Tempo) {}

    now(real: number): number {
        // Why: 同一帧的输入事件可能晚于 requestAnimationFrame 的时间戳。
        if (this.paused || real <= this.anchorReal) {
            return this.anchorTime;
        }
        return this.tempo.tick(this.tempo.seconds(this.anchorTime) + (real - this.anchorReal) / 1000);
    }

    set(time: number, real: number): void {
        this.anchorTime = time;
        this.anchorReal = real;
    }

    setTempo(tempo: Tempo, real: number): void {
        this.set(this.now(real), real);
        this.tempo = tempo;
    }

    setPaused(paused: boolean, real: number): void {
        this.set(this.now(real), real);
        this.paused = paused;
    }
}
