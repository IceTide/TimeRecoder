/** 合成柔和的双泛音完成提示钟声（零外部音频文件） */
export function playCompletionChime(variant: 'focus' | 'break' = 'focus'): void {
  try {
    const w = window as typeof window & { webkitAudioContext?: typeof AudioContext }
    const Ctor = w.AudioContext || w.webkitAudioContext
    if (!Ctor) return
    const ctx = new Ctor()
    const now = ctx.currentTime
    const notes = variant === 'focus' ? [523.25, 659.25, 783.99] : [440, 554.37]

    notes.forEach((freq, idx) => {
      const start = now + idx * 0.14
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(freq, start)

      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.95)

      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(start)
      osc.stop(start + 1.0)
    })

    window.setTimeout(() => {
      void ctx.close().catch(() => {})
    }, 1800)
  } catch {
    // 静音或受限环境忽略即可
  }
}
