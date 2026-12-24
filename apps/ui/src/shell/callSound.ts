/** The sound of a call from a tablet: two tones, again every few seconds until somebody answers. */

const EVERY_MS = 4000;
let audio: AudioContext | null = null;

function ring(): void {
  try {
    audio ??= new AudioContext();
    // A browser that was never clicked plays nothing; the entry on the screen still stands.
    if (audio.state === 'suspended') void audio.resume();
    const t = audio.currentTime;
    for (const [i, hz] of [880, 660, 880].entries()) {
      const tone = audio.createOscillator();
      const level = audio.createGain();
      tone.type = 'square';
      tone.frequency.value = hz;
      level.gain.setValueAtTime(0.25, t + i * 0.22);
      level.gain.exponentialRampToValueAtTime(0.001, t + i * 0.22 + 0.2);
      tone.connect(level).connect(audio.destination);
      tone.start(t + i * 0.22);
      tone.stop(t + i * 0.22 + 0.21);
    }
  } catch {
    // No sound on this computer.
  }
}

/** Rings now and until the returned function is called. */
export function startRinging(): () => void {
  ring();
  const timer = setInterval(ring, EVERY_MS);
  return () => clearInterval(timer);
}
