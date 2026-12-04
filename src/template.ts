export interface TemplateVars {
  issueId: string
  prNumber?: number | string
  prUrl?: string
  branch?: string
  feedback?: string
}

const NAMES = new Set(["issueId", "prNumber", "prUrl", "branch", "feedback"])

/** Replaces `{{name}}` placeholders. Known names without a value become ""; unknown names are left as written. */
export function interpolate(template: string, vars: TemplateVars): string {
  return template.replace(/\{\{\s*([A-Za-z]+)\s*\}\}/g, (match, name: string) => {
    if (!NAMES.has(name)) return match
    const value = vars[name as keyof TemplateVars]
    return value === undefined ? "" : String(value)
  })
}
