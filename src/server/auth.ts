import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { db } from './db'
import * as schema from './auth-schema'

export function createAuth(allowSignup = false) {
  return betterAuth({
    appName: 'Family Health Coach',
    baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:3000',
    secret: process.env.BETTER_AUTH_SECRET,
    trustedOrigins: process.env.COACH_MODE === 'demo' ? ['http://localhost:3000','http://127.0.0.1:3000'] : [],
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: { enabled: true, disableSignUp: !allowSignup },
    session: { expiresIn: 60 * 60 * 24 * 14, updateAge: 60 * 60 * 24 },
    rateLimit: { enabled: true, ...(process.env.COACH_MODE === 'demo' && { customRules: { '/sign-in/email': { window:10, max:12 } } }) },
  })
}

export const auth = createAuth()
