// Klassische Teams-Töne: dieselben Dateien, die die Teams-Web-App abspielt. ring.mp3 klingelt bei
// eingehenden Anrufen, Teams_Call_Ringing.mp3 ist der Freiton, solange ein ausgehender Anruf klingelt
// (callRingingService, outgoingCallRingAudio). Beide sind derzeit dieselbe Melodie, 7,6 s, in Schleife.
// Die Dateien gehören Microsoft und liegen deshalb nicht im Repo. Plenum lädt sie wie die Web-App vom
// öffentlichen Teams-CDN (getStaticsPath macht aus assets/audio/… evergreen-assets/audio/…).
export const TEAMS_SOUND_FILES = { ring: 'ring.mp3', ringback: 'Teams_Call_Ringing.mp3' } as const
export type TeamsSound = keyof typeof TEAMS_SOUND_FILES

// Standard-staticsPath der Web-App, dahinter die neue Microsoft-Domain mit denselben Dateien
const HOSTS = ['https://statics.teams.cdn.office.net', 'https://teams.public.onecdn.static.microsoft']

export function isTeamsSound(v: unknown): v is TeamsSound {
  return typeof v === 'string' && Object.hasOwn(TEAMS_SOUND_FILES, v)
}

export function teamsSoundUrls(sound: TeamsSound): string[] {
  return HOSTS.map((h) => `${h}/evergreen-assets/audio/${TEAMS_SOUND_FILES[sound]}`)
}
