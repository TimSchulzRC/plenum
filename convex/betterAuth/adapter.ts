import { createApi } from '@convex-dev/better-auth'
import { createAuthOptions } from './auth'
import schema from './schema'

// Datenbank-Funktionen, über die Better Auth seine Tabellen in der Komponente liest und schreibt.
// consumeOne und incrementOne braucht Better Auth ab 1.7 (Codes einlösen, Zähler).
export const { create, findOne, findMany, updateOne, updateMany, deleteOne, deleteMany, consumeOne, incrementOne } = createApi(schema, createAuthOptions)
