// The chosen sidekick: the LED matrix dither blob, without the drips, with the agent layer on top.
Jarvis.register(Jarvis.ditherKit({
  id: 'sidekick', label: 'Sidekick', matrix: true, pixel: 1.3, glow: 0.55, speed: 80,
  pal: [[6, 12, 22], [18, 72, 108], [56, 189, 248], [165, 243, 252], [248, 250, 252]],
  plugin: (kit) => Jarvis.agentPlugin?.(kit) ?? null,
}));
