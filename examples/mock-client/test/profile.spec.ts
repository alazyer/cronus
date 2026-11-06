import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { UserProfile } from '../src/frontend/UserProfile.js'
import { User } from '../src/types/user.js'

describe('UserProfile Component Unit Test', () => {
  const sampleUser: User = {
    id: 'u-1',
    name: 'Alice Developer',
    email: 'alice@test.com',
    role: 'developer',
    preferences: { theme: 'dark', emailNotifications: true }
  }

  it('renders user details and role badge', () => {
    const el = UserProfile({ user: sampleUser })
    expect(el.props.className).toBe('user-profile-card')
    expect(el.props['data-testid']).toBe('user-profile')

    const children = React.Children.toArray(el.props.children) as Array<React.ReactElement<{ children?: string; onClick?: () => void }>>
    expect(children[0]?.props.children).toBe('Alice Developer')
    expect(children[1]?.props.children).toBe('alice@test.com')
  })

  it('triggers onRoleChange callback when promote button action executes', () => {
    const onRoleChange = vi.fn()
    const el = UserProfile({ user: sampleUser, onRoleChange })

    const children = React.Children.toArray(el.props.children) as Array<React.ReactElement<{ children?: string; onClick?: () => void }>>
    const button = children.find(child => child.type === 'button')
    expect(button).toBeDefined()

    button?.props.onClick?.()
    expect(onRoleChange).toHaveBeenCalledWith('admin')
  })

  it('omits promote button when onRoleChange is undefined', () => {
    const el = UserProfile({ user: sampleUser })
    const children = React.Children.toArray(el.props.children) as Array<React.ReactElement<{ children?: string; onClick?: () => void }>>
    const button = children.find(child => child.type === 'button')
    expect(button).toBeUndefined()
  })
})
