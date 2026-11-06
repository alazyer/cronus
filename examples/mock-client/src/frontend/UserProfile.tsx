import React from 'react'
import { User } from '../types/user.js'

export interface UserProfileProps {
  user: User
  onRoleChange?: (newRole: User['role']) => void
}

export function UserProfile({ user, onRoleChange }: UserProfileProps): React.JSX.Element {
  return (
    <div className="user-profile-card" data-testid="user-profile">
      <h2>{user.name}</h2>
      <p className="email">{user.email}</p>
      <span className={`badge badge-${user.role}`}>{user.role}</span>
      {onRoleChange && (
        <button
          type="button"
          onClick={() => onRoleChange('admin')}
          className="promote-btn"
        >
          Promote to Admin
        </button>
      )}
    </div>
  )
}
