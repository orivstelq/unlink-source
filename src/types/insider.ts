// Content identifiers are random per contribution; no participant identifier is serialized.
export type InsiderMessage={id:string;conversationId:string;parentId:string|null;depth:number;body:string|null;alias:string|null;age:string|null;removed:boolean;isMine:boolean};
export type InsiderItem=InsiderMessage&{title:string;category:string;closed:boolean};
export type InsiderPage={items:InsiderItem[];nextCursor:string|null;canContribute:boolean;canModerate:boolean;root?:InsiderMessage;title?:string;category?:string;closed?:boolean};
export type InsiderDecisionItem={id:string;conversationId:string;body:string;hidden:boolean;removed?:boolean;version:number};
export type InsiderReview={entry:InsiderDecisionItem;context:{title:string;root:string;parent:string|null};reports:{id:string;reason:string;explanation:string|null;status:string}[];history:{action:string;version:number}[]};
export type InsiderQueue={items:InsiderDecisionItem[];nextCursor:string|null};
