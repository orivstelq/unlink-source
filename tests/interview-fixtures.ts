import type { InterviewInput } from '../src/lib/interview-policy';
export function interviewFields(overrides:Partial<InterviewInput>={}):InterviewInput {
 return {roomSlug:'waiting-room',roleTitle:'Synthetic engineer',companySlug:null,unlistedCompany:'Synthetic unlisted company',experienceType:'full_time',stages:['recruiter','technical'],format:'remote',topics:['TypeScript','Testing'],preparation:'Synthetic preparation advice, not a genuine interview account.',narrative:'Synthetic interview fixture. This is not real community activity.',experienceMonth:null,outcome:'prefer_not_to_say',...overrides};
}
