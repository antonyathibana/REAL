# REAL Campus MVP plan

> This is the plan. For what is built today — college sign-up, membership, onboarding and privacy — see [campus.md](campus.md).

## Positioning

REAL is a verified digital campus for college students. It is not a generic social network copied from consumer apps; it is a secure, useful hub for students to join their college community, discover people, events and opportunities, and build trust through official education email verification.

## Core product idea

One verified student identity leads to one real campus community. Students register with an official college email, confirm the domain, choose department and year, and are then placed into the community that matches their academic life.

## Phase 1 architecture

### Authentication and identity

- Official college email as the primary identity signal
- OTP or email verification for each new account
- College-domain detection and mapping to the right campus
- Student profile privacy controls and account deletion workflow
- Secure credential storage and moderation-ready audit trails

### Data model

The MVP keeps the domain model intentionally small and relational:

- users
- colleges
- college_domains
- departments
- courses
- communities
- community_members
- posts
- comments
- likes
- follows
- events
- event_attendees
- clubs
- club_members
- marketplace_listings
- lost_found_items
- resources
- opportunities
- polls
- poll_options
- poll_votes
- notifications
- reports
- blocks
- messages
- roles
- moderation_actions

### MVP priority flow

1. College email registration
2. Verification
3. Profile
4. College feed
5. Communities
6. Posts
7. Events
8. Clubs
9. Opportunities
10. Marketplace
11. Lost & found
12. Notes and resources
13. Polls
14. Anonymous verified discussions
15. Notifications
16. Reporting and blocking
17. Basic admin dashboard

## Product principles

- Verified student identity comes before engagement metrics.
- Relevance beats popularity.
- Safety controls are part of the product, not an afterthought.
- The first campus is the key launch focus; expansion should happen college by college.

## Launch strategy

The MVP should launch with a single college and a small group of verified students first:

- first 10 students
- first 50
- first 100
- first 500

The key metrics are retention, campus activity and trust, not vanity measures such as raw follower count.

## Recommended next build order

1. Authentication, college-domain verification and onboarding
2. Profile and campus feed
3. Communities and department groups
4. Events and clubs
5. Opportunities and resources
6. Marketplace and lost & found
7. Anonymous verified discussions and polls
8. Notifications, search and moderation
9. Admin dashboard and deployment
