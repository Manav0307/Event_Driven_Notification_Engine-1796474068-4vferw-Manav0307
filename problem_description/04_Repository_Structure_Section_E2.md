# Section E2 — Repository Structure

Source: `ZeTheta_Event_Driven_Notification_Engine.pdf`, Section E2, pages 55–56.

The tree is split across the page break in the PDF (it stops after `compliance/dnd/` on page 55 and continues on page 56). The two pages are joined below into one tree.

Your repository MUST follow this exact structure. The automated assessment tool expects these paths:

```text
BE-6B-NotificationEngine-[YourName]/
├── .github/
│   └── workflows/
│       └── ci.yml
├── docs/
│   ├── architecture.md
│   ├── api-specification.yaml
│   ├── event-taxonomy.yaml
│   ├── database-schema.md
│   ├── sequence-diagrams/
│   └── performance-benchmarks.md
├── src/
│   ├── config/
│   ├── events/
│   │   ├── models/
│   │   ├── validators/
│   │   └── taxonomy.yaml
│   ├── notifications/
│   │   ├── engine/
│   │   ├── routing/
│   │   └── state-machine/
│   ├── delivery/
│   │   ├── providers/
│   │   ├── circuit-breaker/
│   │   └── retry/
│   ├── templates/
│   │   ├── engine/
│   │   ├── definitions/
│   │   └── locales/
│   ├── preferences/
│   ├── compliance/
│   │   ├── dnd/
│   │   ├── frequency-cap/
│   │   └── quiet-hours/
│   ├── analytics/
│   ├── api/
│   │   ├── routes/
│   │   ├── middleware/
│   │   └── validators/
│   ├── database/
│   │   ├── migrations/
│   │   ├── seeds/
│   │   └── models/
│   └── utils/
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── e2e/
│   └── load/
├── templates/              (Handlebars template files)
├── docker-compose.yml
├── docker-compose.test.yml
├── Dockerfile
├── .env.example
├── .zetheta-project.json
├── tsconfig.json
├── jest.config.ts
├── package.json
├── README.md
├── ARCHITECTURE.md
├── CHANGELOG.md
└── DEPLOYMENT.md
```

`src/templates/` holds the template engine, definitions, and locale files. The root `templates/` directory holds the Handlebars template files. `docs/sequence-diagrams/` is a directory; the PDF does not list files inside it.
