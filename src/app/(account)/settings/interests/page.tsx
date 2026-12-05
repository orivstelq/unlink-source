import {InterestSettings} from "./interest-form";
import {fieldDirectory} from "@/server/db/fields";
import {runtimeDatabaseTarget} from "@/server/db/clients";
export default async function Interests(){const fields=await fieldDirectory(new URLSearchParams({limit:"50"}),runtimeDatabaseTarget());return <><h1>Private interests</h1><p>Choose fields to find Rooms. Optional, private and editable. These are interests, not professional credentials.</p><InterestSettings initial={fields}/></>;}
