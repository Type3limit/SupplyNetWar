export class Clock {
    private anchorTime = 0;
    private anchorReal = 0;
    speed = 1;
    paused = true;

    constructor(private readonly ticksPerSecond: number) {}

    now(real: number): number {
        // Why: 同一帧的输入事件可能晚于 requestAnimationFrame 的时间戳。
        if (this.paused || real <= this.anchorReal) {
            return this.anchorTime;
        }
        return this.anchorTime + ((real - this.anchorReal) / 1000) * this.ticksPerSecond * this.speed;
    }

    set(time: number, real: number): void {
        this.anchorTime = time;
        this.anchorReal = real;
    }

    setSpeed(speed: number, real: number): void {
        this.set(this.now(real), real);
        this.speed = speed;
    }

    setPaused(paused: boolean, real: number): void {
        this.set(this.now(real), real);
        this.paused = paused;
    }
}
