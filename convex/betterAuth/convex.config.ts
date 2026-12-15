import { defineComponent } from 'convex/server'

// Better Auth als lokale Komponente: Ihr Schema (schema.ts) erzeugt die Better-Auth-CLI aus auth.ts,
// so kommen weitere Plugins mit eigenen Tabellen später ohne Umzug der Daten dazu.
const component = defineComponent('betterAuth')

export default component
