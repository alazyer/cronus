# User Data Export & Statistics Feature

## Goals & Objectives
- Allow enterprise clients to retrieve summary statistics of registered users.
- Provide JSON data export endpoint for user profiles with sanitized preferences.

## Scope Boundary
- In Scope: GET /api/users/stats endpoint, user role aggregation, sanitized export.
- Out of Scope: Streaming export to S3 or Kafka, binary zip exports.

## Acceptance Criteria
- [ ] GET /api/users/stats returns status 200 with total count and counts grouped by role.
- [ ] Stats endpoint must calculate role counts dynamically from current in-memory store.
- [ ] Unknown roles must not crash the calculation and be grouped safely.
- [ ] Response adheres strictly to typed UserStatsResponse schema.

## Open Questions & Ambiguities
- Should inactive or deleted users be included in statistics?

## Security & Edge Risks
- Ensure user passwords or sensitive tokens are never exposed in statistics responses.
