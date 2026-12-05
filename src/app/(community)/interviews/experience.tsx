import Link from "next/link";
import { EXPERIENCE_TYPES, INTERVIEW_STAGES, INTERVIEW_FORMATS, INTERVIEW_OUTCOMES, type InterviewExperience } from "@/lib/interview-policy";
import type { PublicPost } from "@/types/public";
import styles from "./interviews.module.css";
export function InterviewContent({experience,narrative,company}:{experience:InterviewExperience;narrative:string;company?:PublicPost['company']}) {
 return <section className={styles.experience} aria-label="Interview experience">
  <p className={styles.disclosure}>Self-reported interview experience. User submissions are not independently verified and do not establish employment or company endorsement.</p>
  <h2>Role and context</h2><p>{experience.roleTitle} · {EXPERIENCE_TYPES[experience.experienceType]}</p>
  {company?<p>Listed company: <Link href={`/companies/${company.slug}`}>{company.name}</Link>. Directory facts and this personal account are separate.</p>:experience.unlistedCompany?<p>Company name (self-reported): {experience.unlistedCompany}. This is not a reviewed directory entry.</p>:<p>Company not shared or the directory association is unavailable.</p>}
  {experience.experienceMonth&&<p>Approximate month: {experience.experienceMonth}</p>}
  <h2>Interview process</h2><p>Format: {INTERVIEW_FORMATS[experience.format]}</p><ol>{experience.stages.map(stage=><li key={stage}>{INTERVIEW_STAGES[stage]}</li>)}</ol>
  <h2>Topics and skills</h2><p>{experience.topics.length?experience.topics.join(', '):'Not shared.'}</p>
  <h2>Personal narrative</h2><p className={styles.body}>{narrative}</p>
  <h2>Preparation and advice</h2><p className={styles.body}>{experience.preparation??'Not shared.'}</p>
  <h2>Self-reported outcome</h2><p>{INTERVIEW_OUTCOMES[experience.outcome]}</p>
 </section>;
}
