import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { User, UserPreferences } from '../types/user.js'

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
      user.preferences = {
        theme: req.body.theme ?? user.preferences?.theme ?? 'system',
        emailNotifications: req.body.emailNotifications ?? user.preferences?.emailNotifications ?? true
      }
      return reply.status(200).send(user)
    }
  )
}
