import { describe, it, expect } from 'vitest'
import fastify from 'fastify'
import { registerUserRoutes } from '../src/backend/routes.js'
import { User, UserPreferences } from '../src/types/user.js'

describe('Mock Client Fastify API Integration', () => {
  it('serves GET /api/users with typed user records', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'GET',
      url: '/api/users'
    })

    expect(res.statusCode).toBe(200)
    const users = JSON.parse(res.payload) as User[]
    expect(users).toHaveLength(2)
    expect(users[0]?.name).toBe('Alice Engineer')
    expect(users[0]?.role).toBe('developer')
  })

  it('updates preferences via PATCH /api/users/:id/preferences', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const updatePayload: Partial<UserPreferences> = {
      theme: 'light',
      emailNotifications: false
    }

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/u-1/preferences',
      payload: updatePayload
    })

    expect(res.statusCode).toBe(200)
    const updated = JSON.parse(res.payload) as User
    expect(updated.preferences?.theme).toBe('light')
    expect(updated.preferences?.emailNotifications).toBe(false)
  })

  it('returns 404 for nonexistent user lookup', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'GET',
      url: '/api/users/u-999'
    })

    expect(res.statusCode).toBe(404)
  })

  it('updates role via PATCH /api/users/:id/role', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/u-1/role',
      payload: { role: 'admin' }
    })

    expect(res.statusCode).toBe(200)
    const updated = JSON.parse(res.payload) as User
    expect(updated.role).toBe('admin')
  })

  it('rejects invalid role with 400 Bad Request', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/u-1/role',
      payload: { role: 'super-admin' }
    })

    expect(res.statusCode).toBe(400)
    const data = JSON.parse(res.payload)
    expect(data.error).toContain('Invalid role')
  })

  it('rejects invalid theme in preferences with 400 Bad Request', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/u-1/preferences',
      payload: { theme: 'neon-cyber' }
    })

    expect(res.statusCode).toBe(400)
    const data = JSON.parse(res.payload)
    expect(data.error).toContain('Invalid theme')
  })

  it('rejects non-boolean emailNotifications with 400 Bad Request', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'PATCH',
      url: '/api/users/u-1/preferences',
      payload: { emailNotifications: 'yes' }
    })

    expect(res.statusCode).toBe(400)
    const data = JSON.parse(res.payload)
    expect(data.error).toContain('emailNotifications must be a boolean')
  })
})
