# DevFlow AI

DevFlow AI is a full-stack bug tracking and management application.
It helps teams report bugs, assign them to developers, track their
progress, and use AI to explore possible causes and fixes.

## Features

- Register and log in with role-based access
- Create, search, edit, and track bugs
- Assign bugs to developers
- Add comments and view activity history
- Detect potentially duplicate bug reports
- Get rule-based priority and severity recommendations
- Analyze bugs using Google Gemini
- Create GitHub Issues from the application

## User roles

| Role | Main responsibilities |
| --- | --- |
| Admin | Manage users, view and manage bugs, and assign bugs to developers |
| Developer | View assigned bugs, update their status, and add comments |
| Tester | Report bugs and follow the progress of their reported bugs |

New accounts receive the **TESTER** role automatically. An Admin can
change a user's role between Tester and Developer.

## Technologies

- **Frontend:** React, HTML, CSS, JavaScript
- **Backend:** Node.js and Express
- **Database:** PostgreSQL
- **ORM:** Prisma
- **AI:** Google Gemini API
- **Integration:** GitHub REST API

## Local setup

### Prerequisites

- Node.js and npm
- PostgreSQL
- A PostgreSQL database for DevFlow AI
- A Gemini API key for AI analysis
- A GitHub token with access to the selected repository for GitHub Issue creation

### Backend

Open a terminal in the `server` folder and install dependencies:

```powershell
cd server
npm install