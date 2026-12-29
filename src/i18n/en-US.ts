export const enUS = {
  app: {
    name: "ScholarMind",
    tagline: "Local-first Academic Workbench",
    loading: "Initializing local workbench…",
  },
  nav: {
    dashboard: "Dashboard",
    workspace: "Project Workspace",
    templates: "Templates",
    settings: "Settings",
    collapseSidebar: "Collapse sidebar (⌘/Ctrl+B)",
    expandSidebar: "Expand sidebar (⌘/Ctrl+B)",
    querySlot: "Query Model",
    batchSlot: "Batch Model",
    unconfigured: "Not set",
    switchTheme: "Toggle light/dark appearance",
  },
  onboarding: {
    title: "Welcome to ScholarMind Desktop",
    subtitle:
      "Configure your AI providers and scholarly sources in 3 quick steps. Keys stay strictly in local secure storage.",
    skip: "Skip for now",
    step1Title: "1. AI Provider & Dual Model Slots",
    step2Title: "2. PubMed & EasyScholar (Optional)",
    step3Title: "3. Review & Launch Workbench",
    next: "Next",
    prev: "Back",
    finish: "Enter Workbench",
  },
  workspace: {
    title: "Project Workspace",
    subtitle:
      "Literature ingestion, AI structured extraction, full-width review, and export",
    emptyTitle: "Select or create a research project",
    emptyDesc:
      "Retrieve directly from PubMed or import Web of Science, PubMed MEDLINE/NBIB, ScienceDirect, RIS, and BibTeX files with cross-project deduplication and zero-cost cache reuse.",
    readinessTitle: "Readiness Checklist",
    configureNow: "Open Settings",
    openWizard: "Reopen Setup Wizard",
    viewTemplates: "Browse Templates",
  },
  templates: {
    title: "Template Center",
    subtitle:
      "Structured extraction templates, version snapshots, and live System Prompt preview",
    builtinBadge: "Built-in",
    readonlyNotice:
      "Built-in templates are read-only. Duplicate any template to customize fields, manage versions, and share via JSON.",
    fieldsHeading: "Structured Extraction Fields",
    promptHeading: "Live System Prompt Preview",
    copyPrompt: "Copy Prompt",
    copied: "Copied",
    required: "Required",
    optional: "Optional",
  },
  settings: {
    title: "Settings",
    subtitle:
      "Manage AI models & slots, scholarly data sources, review preferences, backup, security, and updates",
    tabs: {
      models: "AI Models & Slots",
      datasources: "Data Sources & Metrics",
      preferences: "Analysis & Review",
      backup: "Backup & Migration",
      security: "Security & Diagnostics",
      appearance_updates: "Appearance & Updates",
    },
  },
} as const;
