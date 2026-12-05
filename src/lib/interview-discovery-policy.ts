import { createHash } from "node:crypto";
import { discoveryQuery } from "./discovery-policy";
import { parseFeedQuery } from "./feed-policy";
import { PostInputError, companySlug } from "./post-policy";
import { INTERVIEW_STAGES, INTERVIEW_OUTCOMES } from "./interview-policy";
export function interviewQuery(query: URLSearchParams) {
 const keys = ["q", "role", "stage", "outcome", "company", "limit", "cursor"];
 if ([...query.keys()].some(key => !keys.includes(key)) || keys.some(key => query.getAll(key).length > 1)) throw new PostInputError("Invalid interview filters.");
 const search = discoveryQuery(new URLSearchParams({ q: query.get("q") ?? "" }));
 const role = discoveryQuery(new URLSearchParams({ q: query.get("role") ?? "" }));
 const stage = query.get("stage") || null, outcome = query.get("outcome") || null, company = query.get("company") || null;
 if (stage && !Object.hasOwn(INTERVIEW_STAGES, stage) || outcome && !Object.hasOwn(INTERVIEW_OUTCOMES, outcome)) throw new PostInputError("Choose a valid stage and outcome filter.");
 if (company) companySlug(company);
 const scope = `interviews:${createHash("sha256").update(JSON.stringify([search.q.toLowerCase(), role.q.toLowerCase(), stage, outcome, company])).digest("hex").slice(0, 24)}`;
 const pageQuery = new URLSearchParams(); for (const key of ["limit", "cursor"]) if (query.has(key)) pageQuery.set(key, query.get(key)!);
 return { q: search.q, tsquery: search.q ? search.tsquery : null, role: role.q, roleQuery: role.q ? role.tsquery : null, stage, outcome, company, scope, ...parseFeedQuery(pageQuery, scope) };
}
