import { describe, it, expect } from 'vitest'
import fastify from 'fastify'
import { registerUserRoutes } from '../src/backend/routes.js'
import { User, UserPreferences, UserStatsResponse } from '../src/types/user.js'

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

  it('creates new user via POST /api/users', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: {
        name: 'Charlie Designer',
        email: 'charlie@client.com',
        role: 'viewer',
        preferences: { theme: 'dark', emailNotifications: true }
      }
    })

    expect(res.statusCode).toBe(201)
    const created = JSON.parse(res.payload) as User
    expect(created.id).toMatch(/^u-\d+$/)
    expect(created.name).toBe('Charlie Designer')
    expect(created.role).toBe('viewer')
  })

  it('rejects POST /api/users without valid email or name', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const missingName = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: { email: 'bad@client.com' }
    })
    expect(missingName.statusCode).toBe(400)

    const badEmail = await app.inject({
      method: 'POST',
      url: '/api/users',
      payload: { name: 'Dan', email: 'invalid-email-format' }
    })
    expect(badEmail.statusCode).toBe(400)
  })

  it('deletes user via DELETE /api/users/:id and handles 404', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const deleteRes = await app.inject({
      method: 'DELETE',
      url: '/api/users/u-2'
    })
    expect(deleteRes.statusCode).toBe(200)

    const getRes = await app.inject({
      method: 'GET',
      url: '/api/users/u-2'
    })
    expect(getRes.statusCode).toBe(404)

    const deleteNonexistent = await app.inject({
      method: 'DELETE',
      url: '/api/users/u-nonexistent'
    })
    expect(deleteNonexistent.statusCode).toBe(404)
  })

  it('serves GET /api/users/stats returning total and role aggregation (AC-01, AC-02, AC-04)', async () => {
    const app = fastify()
    await registerUserRoutes(app)

    const res = await app.inject({
      method: 'GET',
      url: '/api/users/stats'
    })

    expect(res.statusCode).toBe(200)
    const stats = JSON.parse(res.payload) as UserStatsResponse
    expect(typeof stats.total).toBe('number')
    expect(stats.total).toBeGreaterThanOrEqual(1)
    expect(stats.byRole).toBeDefined()
    expect(typeof stats.generatedAt).toBe('string')
  })
})

