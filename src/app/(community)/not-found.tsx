import Link from "next/link";
export default function MissingRoom() { return <><h1>This Room is unavailable.</h1><p>It may be closed or the address may be incorrect.</p><Link href="/rooms">Browse open Rooms</Link></>; }
