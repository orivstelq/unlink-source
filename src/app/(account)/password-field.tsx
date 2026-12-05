"use client";
import { useId, useState } from "react";
import styles from "./account.module.css";
export function PasswordField({label,autoComplete,minLength}:{label:string;autoComplete:"current-password"|"new-password";minLength:number}) {
  const id=useId();const [visible,setVisible]=useState(false);
  return <><label className={styles.passwordLabel} htmlFor={id}>{label}</label><div className={styles.passwordControl}><input id={id} name="password" type={visible?"text":"password"} autoComplete={autoComplete} minLength={minLength} maxLength={128} required/><button type="button" className={`${styles.button} ${styles.secondary}`} aria-label={visible?"Hide password":"Show password"} aria-controls={id} aria-pressed={visible} onClick={()=>setVisible(!visible)}>{visible?"Hide":"Show"}</button></div></>;
}
