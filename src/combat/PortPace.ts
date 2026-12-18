/** Multipliers on top of each loadout's handling. Keep physics, weapon clocks and round time in seconds. */
export const PORT_PACE = {
  walk: 0.66,
  sprint: 0.72,
  acceleration: 10,
  // AI run and sprint use different base speeds from the player's.
  patrol: 0.7,
  rush: 0.76,
  strafe: 0.72,
  reverseAfter: 1.65,
  acquire: 0.19,
  burstPause: 0.28,
};

export function portPace(setting: string, mode: string, enabled: boolean) {
  return enabled && mode === 'tdm' && (setting === 'docks' || setting === 'oldport');
}
