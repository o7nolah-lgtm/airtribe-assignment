// Seed data. All people are fictional; emails use the reserved example.com
// domain. Phone numbers are in E.164.

export type ProgramSlug =
  | "product-management"
  | "data-analytics"
  | "data-science"
  | "backend-engineering"
  | "frontend-engineering";

// `audience`, `curriculum`, `format`: what the bot may say, taken from
// Airtribe's public program pages (read 2026-12-18). Paraphrased; no fees,
// dates, discounts or job or salary claims. The site has pages for Product
// Management ("AI-First Product Management Launchpad") and for software
// engineering ("AI-First Software Engineering Launchpad", used here for
// Backend Engineering, its backend track). It has none for Data Analytics,
// Data Science or Frontend Engineering, so those have no facts: the bot says
// the team will share the details.
export type ProgramFacts = { audience: string | null; curriculum: string | null; format: string | null };

export const PROGRAMS: ({ slug: ProgramSlug; name: string; description: string } & ProgramFacts)[] = [
  {
    slug: "product-management",
    name: "Product Management",
    description:
      "A live, cohort-based program for working professionals moving into or growing in product roles. Covers product discovery, user research, prioritisation, writing specs, working with engineering and design, and using metrics to make product decisions. Learning is hands-on, with case studies and projects.",
    audience:
      "Working professionals and students moving into product roles, including people from non-tech backgrounds: engineers, consultants, marketers, QA and business analysts. No coding or MBA needed; a basic understanding of tech helps.",
    curriculum:
      "Product discovery and user research, product strategy and prioritisation, prototyping in Figma with AI tools, product analytics (SQL, funnels, A/B tests), tech basics for PMs (APIs, Git), and building with AI: LLMs, RAG, agents and evals. Portfolio projects throughout, a capstone, and practice for PM interviews.",
    format:
      "Live, cohort-based and fully online, about 16 weeks. Live sessions on weekends led by mentors, a weekly Q&A, and recordings if you miss one. About 10 to 12 hours a week. A Slack community of learners.",
  },
  {
    slug: "data-analytics",
    name: "Data Analytics",
    description:
      "A live, cohort-based program on turning data into business decisions. Covers SQL, spreadsheets, a BI/dashboard tool, basic statistics and how to present insights to stakeholders, built around practical projects on realistic business data.",
    audience: null,
    curriculum: null,
    format: null,
  },
  {
    slug: "data-science",
    name: "Data Science",
    description:
      "A live, cohort-based program on building predictive models. Covers Python for data work, statistics, machine learning fundamentals, model evaluation and taking a model from notebook to a usable result. Best suited to people comfortable with some programming.",
    audience: null,
    curriculum: null,
    format: null,
  },
  {
    slug: "backend-engineering",
    name: "Backend Engineering",
    description:
      "A live, cohort-based program for developers who want to build production backend systems. Covers API design, databases, caching, queues, system design basics and deploying and monitoring services, through hands-on projects.",
    audience:
      "Developers who want to build production backend systems. You need some experience with at least one programming language, ideally JavaScript; no AI or ML background needed. Suits frontend, QA, backend, DevOps, mobile and support engineers, and CS students.",
    curriculum:
      "Backend systems in Java, Node.js or Python, low-level design, databases, caching and queues, system design, applied AI engineering (LLMs, RAG, agents, evals) and deploying services. You build production-grade systems that go on your GitHub, with DSA and interview practice alongside.",
    format:
      "Live, cohort-based and online, about 6 months. Live sessions on weekends, an assignment every module, recordings if you miss a session, and 1:1 mentor calls for feedback. About 12 to 14 hours a week.",
  },
  {
    slug: "frontend-engineering",
    name: "Frontend Engineering",
    description:
      "A live, cohort-based program on building modern web interfaces. Covers JavaScript and TypeScript in depth, a component framework, state management, performance, accessibility and testing, through hands-on projects.",
    audience: null,
    curriculum: null,
    format: null,
  },
];

export type SeedContact = {
  phone: string;
  name?: string;
  email?: string;
  jobRole?: string;
  yearsExperience?: number;
  interestedProgram?: ProgramSlug;
  notInterested?: boolean;
  enrollments?: { program: ProgramSlug; cohort: string }[];
  // A complete lead that already exists for this contact.
  lead?: ProgramSlug;
};

export const CONTACTS: SeedContact[] = [
  // ----- enrolled learners -----
  {
    phone: "+919990000001",
    name: "Arjun Mehta",
    email: "arjun.mehta@example.com",
    jobRole: "Data Analyst at Northwind Retail",
    yearsExperience: 3,
    enrollments: [{ program: "data-analytics", cohort: "Cohort 12" }],
  },
  {
    phone: "+919990000002",
    name: "Neha Kapoor",
    email: "neha.kapoor@example.com",
    jobRole: "Associate Product Manager at Brightpath",
    yearsExperience: 2,
    enrollments: [{ program: "product-management", cohort: "Cohort 8" }],
  },
  {
    // Enrolled in two programs: tickets must pick the right one.
    phone: "+919990000003",
    name: "Vikram Rao",
    email: "vikram.rao@example.com",
    jobRole: "Software Engineer at Lumen Labs",
    yearsExperience: 5,
    enrollments: [
      { program: "backend-engineering", cohort: "Cohort 5" },
      { program: "data-science", cohort: "Cohort 3" },
    ],
  },

  // ----- past visitors who never finished -----
  {
    // The brief's nudge example: name and program known, rest missing.
    phone: "+919990000011",
    name: "Riya Sharma",
    interestedProgram: "data-analytics",
  },
  {
    // No name: the nudge template must cope.
    phone: "+919990000012",
    email: "priya.n@example.com",
    interestedProgram: "product-management",
  },
  {
    // Only a phone and some details, no program yet.
    phone: "+919990000013",
    name: "Rohan Das",
    jobRole: "Final-year student",
    yearsExperience: 0,
  },
  {
    // Said "don't contact me": can never be nudged.
    phone: "+919990000014",
    name: "Sana Qureshi",
    interestedProgram: "backend-engineering",
    notInterested: true,
  },
  {
    // Already a complete lead for PM: can't be nudged for PM.
    phone: "+919990000015",
    name: "Imran Sheikh",
    email: "imran.sheikh@example.com",
    jobRole: "Business Analyst at Crestline",
    yearsExperience: 4,
    interestedProgram: "product-management",
    lead: "product-management",
  },
];
