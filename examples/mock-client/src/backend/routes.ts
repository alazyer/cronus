import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { User, UserPreferences, Role } from '../types/user.js'

const inMemoryUsers: Map<string, User> = new Map([
  [
    'u-1',
    {
      id: 'u-1',
      name: 'Alice Engineer',
      email: 'alice@client.com',
      role: 'developer',
      preferences: { theme: 'dark', emailNotifications: true }
    }
  ],
  [
    'u-2',
    {
      id: 'u-2',
      name: 'Bob Lead',
      email: 'bob@client.com',
      role: 'admin',
      preferences: { theme: 'system', emailNotifications: false }
    }
  ]
])

const VALID_ROLES = ['admin', 'developer', 'viewer'] as const
const VALID_THEMES = ['light', 'dark', 'system'] as const

export async function registerUserRoutes(fastify: FastifyInstance): Promise<void> {
  // GET /api/users
  fastify.get('/api/users', async (_req: FastifyRequest, reply: FastifyReply) => {
    return reply.status(200).send(Array.from(inMemoryUsers.values()))
  })

  // GET /api/users/:id
  fastify.get('/api/users/:id', async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const user = inMemoryUsers.get(req.params.id)
    if (!user) {
      return reply.status(404).send({ error: 'User not found' })
    }
    return reply.status(200).send(user)
  })

  // PATCH /api/users/:id/role
  fastify.patch(
    '/api/users/:id/role',
    async (
      req: FastifyRequest<{ Params: { id: string }; Body: { role: string } }>,
      reply: FastifyReply
    ) => {
      const user = inMemoryUsers.get(req.params.id)
      if (!user) {
        return reply.status(404).send({ error: 'User not found' })
      }

      const { role } = req.body ?? {}
      if (!role || !VALID_ROLES.includes(role as typeof VALID_ROLES[number])) {
        return reply.status(400).send({
          error: `Invalid role. Allowed values: ${VALID_ROLES.join(', ')}`
        })
      }

      user.role = role as Role
      return reply.status(200).send(user)
    }
  )

  // PATCH /api/users/:id/preferences
  fastify.patch(
    '/api/users/:id/preferences',
    async (
      req: FastifyRequest<{ Params: { id: string }; Body: Partial<UserPreferences> }>,
      reply: FastifyReply
    ) => {
      const user = inMemoryUsers.get(req.params.id)
      if (!user) {
        return reply.status(404).send({ error: 'User not found' })
      }

      const { theme, emailNotifications } = req.body ?? {}
      if (theme !== undefined && !VALID_THEMES.includes(theme as typeof VALID_THEMES[number])) {
        return reply.status(400).send({
          error: `Invalid theme. Allowed values: ${VALID_THEMES.join(', ')}`
        })
      }

      if (emailNotifications !== undefined && typeof emailNotifications !== 'boolean') {
        return reply.status(400).send({
          error: 'emailNotifications must be a boolean'
        })
      }

      user.preferences = {
        theme: theme ?? user.preferences?.theme ?? 'system',
        emailNotifications: emailNotifications ?? user.preferences?.emailNotifications ?? true
      }
      return reply.status(200).send(user)
    }
  )
}
