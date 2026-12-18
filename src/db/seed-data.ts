// Seed data. All people are fictional; emails use the reserved example.com
// domain. Phone numbers are in E.164.

export type ProgramSlug =
  | "product-management"
  | "data-analytics"
  | "data-science"
  | "backend-engineering"
  | "frontend-engineering";

// What the bot may say about each program. Every statement was checked
// against airtribe.live on 2026-12-18:
//   Product Management  /courses/product-management-launchpad
//   Backend Engineering /courses/backend-engineering-launchpad ("AI-First
//                       Software Engineering")
// Anything not found on those pages was removed. The site has no page for
// Data Analytics, Data Science or Frontend Engineering, so those say nothing
// beyond their name and the team shares the details. No fees or dates (the
// pages list them; the team confirms them), no job or salary claims.
export type ProgramFacts = { audience: string | null; curriculum: string | null; format: string | null };

export const PROGRAMS: ({ slug: ProgramSlug; name: string; description: string } & ProgramFacts)[] = [
  {
    slug: "product-management",
    name: "Product Management",
    description:
      "An AI-first, cohort-based product management program for working professionals. Covers product strategy, problem discovery and user research, prioritisation, design collaboration, analytics and metrics, and building with AI, through portfolio projects.",
    audience: "Working professionals moving into product roles. No coding or MBA needed.",
    curriculum:
      "Product strategy, problem discovery and user research, prioritisation, UX and design collaboration, writing a PRD, a Figma prototype built with AI tools, analytics (SQL, funnels, A/B tests), tech basics for PMs (APIs, Git), and LLMs, RAG, agents and evals. 13 portfolio projects, a capstone, and prep for PM interview rounds.",
    format: "Cohort-based, 16 weeks, with a capstone project and interview prep.",
  },
  {
    slug: "data-analytics",
    name: "Data Analytics",
    description: "One of our programs. The team will share what it covers, who it suits and how it runs.",
    audience: null,
    curriculum: null,
    format: null,
  },
  {
    slug: "data-science",
    name: "Data Science",
    description: "One of our programs. The team will share what it covers, who it suits and how it runs.",
    audience: null,
    curriculum: null,
    format: null,
  },
  {
    slug: "backend-engineering",
    name: "Backend Engineering",
    description:
      "An AI-first software engineering program for developers who want to build production backend systems. Covers databases, caching, queues, system design and deploying and monitoring services, through hands-on projects.",
    audience: null,
    curriculum:
      "Backend systems in Java and Spring Boot, Node.js, or Python and Django; low-level design; applied AI (RAG, agents, evals); databases, caching and queues; system design; and deploying services. You build 10 production-grade systems for your GitHub, with a data structures and algorithms track and interview practice.",
    format: "Cohort-based, 6 months, about 12 to 14 hours a week, with an assignment at the end of every module.",
  },
  {
    slug: "frontend-engineering",
    name: "Frontend Engineering",
    description: "One of our programs. The team will share what it covers, who it suits and how it runs.",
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
