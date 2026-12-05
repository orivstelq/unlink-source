import { PostInputError, companySlug, validatePostInput } from "./post-policy";
export const EXPERIENCE_TYPES = { internship: "Internship", full_time: "Full-time", other: "Other" } as const;
export const INTERVIEW_STAGES = { application: "Application", recruiter: "Recruiter screen", assessment: "Assessment", technical: "Technical interview", portfolio: "Portfolio review", hiring_manager: "Hiring manager", panel: "Panel", final: "Final conversation", other: "Other" } as const;
export const INTERVIEW_FORMATS = { remote: "Remote / video", onsite: "On-site", hybrid: "Hybrid", phone: "Phone", other: "Other" } as const;
export const INTERVIEW_OUTCOMES = { offer: "Offer", rejected: "Rejected", pending: "Pending", withdrew: "Withdrew", prefer_not_to_say: "Prefer not to say" } as const;
export type InterviewExperience = {
 roleTitle: string; unlistedCompany: string | null; experienceType: keyof typeof EXPERIENCE_TYPES;
 stages: (keyof typeof INTERVIEW_STAGES)[]; format: keyof typeof INTERVIEW_FORMATS; topics: string[];
 preparation: string | null; experienceMonth: string | null; outcome: keyof typeof INTERVIEW_OUTCOMES;
};
export type InterviewInput = InterviewExperience & { roomSlug: string; companySlug: string | null; narrative: string };
export type InterviewField = keyof InterviewInput;
export class InterviewInputError extends PostInputError {
 constructor(message:string,public readonly field:InterviewField){super(message);}
}
function text(value: unknown, min: number, max: number, label: string,field:InterviewField): string {
 if (typeof value !== "string" || !value.isWellFormed() || value.includes("\0")) throw new InterviewInputError(`Enter valid ${label}.`,field);
 const result = value.trim(); if ([...result].length < min || [...result].length > max) throw new InterviewInputError(`${label} must contain ${min}–${max} characters.`,field);
 return result;
}
function choice<T extends string>(value: unknown, options: Record<T, string>, label: string,field:InterviewField): T {
 if (typeof value !== "string" || !Object.hasOwn(options, value)) throw new InterviewInputError(`Choose a valid ${label}.`,field);
 return value as T;
}
export function validateInterviewInput(value: Record<string, unknown>, now = new Date()): InterviewInput {
 const keys = ["roomSlug", "roleTitle", "companySlug", "unlistedCompany", "experienceType", "stages", "format", "topics", "preparation", "narrative", "experienceMonth", "outcome"];
 if (Object.keys(value).sort().join(",") !== keys.sort().join(",")) throw new PostInputError("Send only the documented interview fields; ownership and verification claims are not accepted.");
 const roleTitle = text(value.roleTitle, 2, 100, "Role/title","roleTitle");
 const narrative = text(value.narrative, 1, 5000, "Personal narrative","narrative");
 let post;try{post = validatePostInput({ roomSlug: value.roomSlug, title: `${roleTitle} · Interview experience`, body: narrative });}catch(error){throw new InterviewInputError(error instanceof Error?error.message:"Choose an available Room.","roomSlug");}
 let company;try{company = value.companySlug === null || value.companySlug === "" ? null : companySlug(value.companySlug);}catch{throw new InterviewInputError("Choose an available company.","companySlug");}
 const unlistedCompany = value.unlistedCompany === null || value.unlistedCompany === "" ? null : text(value.unlistedCompany, 2, 120, "Self-reported company name","unlistedCompany");
 if (company && unlistedCompany) throw new InterviewInputError("Choose a listed company or a self-reported name, not both.","companySlug");
 if (!Array.isArray(value.stages) || !value.stages.length || value.stages.length > 9) throw new InterviewInputError("Choose one to nine interview stages.","stages");
 const stages = value.stages.map(stage => choice(stage, INTERVIEW_STAGES, "interview stage","stages"));
 if (new Set(stages).size !== stages.length) throw new InterviewInputError("Choose each stage once.","stages");
 if (!Array.isArray(value.topics) || value.topics.length > 10) throw new InterviewInputError("Use up to ten topics or skills.","topics");
 const topics = value.topics.map(topic => text(topic, 1, 40, "Topic/skill","topics"));
 if (new Set(topics.map(topic => topic.toLowerCase())).size !== topics.length) throw new InterviewInputError("List each topic once.","topics");
 const preparation = value.preparation === null || value.preparation === "" ? null : text(value.preparation, 1, 2000, "Preparation/advice","preparation");
 const month = value.experienceMonth === null || value.experienceMonth === "" ? null : value.experienceMonth;
 if (month !== null && (typeof month !== "string" || !/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month) || month > now.toISOString().slice(0, 7))) throw new InterviewInputError("Use an optional month from January 2000 through the current month. Do not enter an exact date.","experienceMonth");
 return { roomSlug: post.roomSlug, roleTitle, narrative, companySlug: company, unlistedCompany, stages, topics, preparation, experienceMonth: month as string | null,
  experienceType: choice(value.experienceType, EXPERIENCE_TYPES, "experience type","experienceType"), format: choice(value.format, INTERVIEW_FORMATS, "interview format","format"), outcome: choice(value.outcome, INTERVIEW_OUTCOMES, "self-reported outcome","outcome") };
}

export type InterviewEditFields = Omit<InterviewInput, "roomSlug">;
export type InterviewEditContext = { id:string; version:number; room:import("../types/public").PublicRoom; companyUnavailable:boolean; input:InterviewEditFields };
export function validateInterviewEditInput(value:Record<string,unknown>,now=new Date()) {
 const {expectedVersion,...fields}=value;
 if(!Number.isInteger(expectedVersion)||Number(expectedVersion)<0||Number(expectedVersion)>2147483646||Object.hasOwn(fields,"roomSlug"))throw new PostInputError("Use the current saved version; the Room cannot be changed.");
 // Room comes from SQL during editing; reuse the creation field validator only.
 const {roomSlug:ignored,...input}=validateInterviewInput({...fields,roomSlug:"waiting-room"},now);
 void ignored;
 return {input,expectedVersion:expectedVersion as number};
}
