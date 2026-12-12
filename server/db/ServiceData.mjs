
// Information a service keeps against a user's account.
//
// One record per user per DOMAIN, keyed by the same UID the service is handed when it is
// told to expect that user ( SaltyRNG.id( userId + "@" + domain ) ), so a service never
// learns the account's real id and services of another domain cannot name the record.
// The record also remembers its domain; a service that somehow learned a UID from another
// domain is still refused.
//
// Unlike the account itself (hashed account/email/password) this is kept readable: it is
// what the service needs to use - a name to print, a phone to send a code to, a casino
// card number.

import {sack} from "sack.vfs"
import {l,StoredObject} from "../userDb.mjs"

const MAX_DATA_LENGTH = 16384; // stringified; a profile, not a file store

export class ServiceData extends StoredObject {
	UID = null;
	domain = null; // domain name this record belongs to
	rev = 0;       // counts changes; a writer may pass the rev it read to detect a lost update
	data = {};
	created = new Date();
	updated = null;

	constructor() {
		super( l.storage );
	}

	// the id a service of `domain` knows `user` by
	static uid( user, domain ) {
		return sack.SaltyRNG.id( user.userId + "@" + domain );
	}

	static async get( UID ) {
		if( !UID || "string" !== typeof UID ) return null;
		return ( await l.serviceData.get( UID ) ) || null;
	}

	// Called when a user is authorized into a service: records may only be written for a
	// UID that was really issued, so a service cannot fill the store with invented keys.
	static async ensure( user, domain ) {
		const UID = ServiceData.uid( user, domain );
		let record = await ServiceData.get( UID );
		if( !record ) {
			record = new ServiceData();
			record.UID = UID;
			record.domain = domain;
			await record.store();
			await l.serviceData.set( UID, record );
		}
		return record;
	}

	summary() {
		return { UID:this.UID, rev:this.rev, data:this.data };
	}

	// patch: { set:{key:value,...}, unset:[key,...], rev:(optional) }
	// returns { ok, ...summary } or { ok:false, error, conflict?, ...summary }
	async apply( patch ) {
		patch = patch || {};
		if( "number" === typeof patch.rev && patch.rev !== this.rev )
			return Object.assign( { ok:false, conflict:true, error:"The record changed since it was read." }, this.summary() );
		const next = Object.assign( {}, this.data );
		if( patch.set && "object" === typeof patch.set && !( patch.set instanceof Array ) )
			for( const key in patch.set ) {
				if( patch.set[key] === undefined ) continue;
				next[key] = patch.set[key];
			}
		if( patch.unset instanceof Array )
			for( const key of patch.unset ) delete next[key];
		let text;
		try { text = sack.JSOX.stringify( next ); }
		catch( err ) { return Object.assign( { ok:false, error:"The data cannot be stored." }, this.summary() ); }
		if( text.length > MAX_DATA_LENGTH )
			return Object.assign( { ok:false, error:"The data is too large (limit " + MAX_DATA_LENGTH + " characters)." }, this.summary() );
		this.data = next;
		this.rev++;
		this.updated = new Date();
		await this.store();
		return Object.assign( { ok:true }, this.summary() );
	}
}

// ---- what the service socket asks for -------------------------------------------------
// `domain` is the domain name of the service that is asking (from its registration, never
// from the message).  Both answer with the message to send back.

async function recordFor( domain, msg ) {
	if( !domain ) return { error:"This connection has not registered a service yet." };
	const record = await ServiceData.get( msg.UID );
	// same answer for 'no such user' and 'not yours', so a UID cannot be probed
	if( !record || record.domain !== domain ) return { error:"No such user for this service." };
	return { record };
}

export async function serviceGetData( domain, msg ) {
	const r = await recordFor( domain, msg );
	if( r.error ) return { op:"data", id:msg.id, ok:false, UID:msg.UID, error:r.error };
	return Object.assign( { op:"data", id:msg.id, ok:true }, r.record.summary() );
}

export async function serviceSetData( domain, msg ) {
	const r = await recordFor( domain, msg );
	if( r.error ) return { op:"data", id:msg.id, ok:false, UID:msg.UID, error:r.error };
	const result = await r.record.apply( msg );
	return Object.assign( { op:"data", id:msg.id }, result );
}

// ---- the fields a service declares (service.profile.jsox) -----------------------------
//
//   [ { key:"first", label:"First name", type:"text" }
//   , { key:"phone", label:"Mobile phone", type:"phone" }
//   , { key:"cards", label:"Casino cards", type:"list", item:[
//         { key:"property", label:"Casino", type:"choice", options:[ { value:"south-point", label:"South Point" } ] }
//       , { key:"number", label:"Player number", type:"text" } ] } ]
//
// type is text | phone | email | choice | list.  Every stored value is a string (a list is
// an array of objects of strings), so a card number keeps its leading zeros.
// editable:false is shown to the user but only the service may change it; hidden:true is
// never sent to the user.  max bounds a string's length or a list's row count.

const FIELD_TYPES = [ "text", "phone", "email", "choice", "list" ];
const MAX_TEXT = 200;
const MAX_ROWS = 50;

function normalizeField( f, inList ) {
	if( !f || "object" !== typeof f || "string" !== typeof f.key || !f.key ) return null;
	const type = FIELD_TYPES.includes( f.type ) ? f.type : "text";
	if( inList && type === "list" ) return null; // one level of list is enough
	const field = { key:f.key, label:String( f.label || f.key ), type
		, editable: f.editable !== false, hidden: !!f.hidden
		, max: ( "number" === typeof f.max && f.max > 0 ) ? Math.floor( f.max ) : ( type === "list" ? MAX_ROWS : MAX_TEXT ) };
	if( f.hint ) field.hint = String( f.hint );
	if( type === "choice" ) {
		field.options = [];
		for( const o of ( f.options instanceof Array ? f.options : [] ) ) {
			if( o && "object" === typeof o && o.value !== undefined ) field.options.push( { value:String( o.value ), label:String( o.label || o.value ) } );
			else if( "string" === typeof o || "number" === typeof o ) field.options.push( { value:String( o ), label:String( o ) } );
		}
	}
	if( type === "list" ) {
		field.item = [];
		for( const sub of ( f.item instanceof Array ? f.item : [] ) ) {
			const s = normalizeField( sub, true );
			if( s && !field.item.find( ( x )=>x.key === s.key ) ) field.item.push( s );
		}
		if( !field.item.length ) return null;
	}
	return field;
}

// one field list for a domain from the declarations of its services; the first service to
// declare a key defines it
export function mergeFields( profiles ) {
	const fields = [];
	for( const profile of profiles ) {
		if( !( profile instanceof Array ) ) continue;
		for( const f of profile ) {
			const field = normalizeField( f, false );
			if( field && !fields.find( ( x )=>x.key === field.key ) ) fields.push( field );
		}
	}
	return fields;
}

// what the user is shown: declared, not hidden
export function userView( fields, data ) {
	const shown = fields.filter( ( f )=>!f.hidden );
	const out = {};
	for( const f of shown ) if( data && f.key in data ) out[f.key] = data[f.key];
	return { fields:shown, data:out };
}

function checkValue( field, value ) {
	if( "string" !== typeof value ) return { error:field.label + " must be text." };
	value = value.trim();
	if( value.length > field.max ) return { error:field.label + " is too long (limit " + field.max + ")." };
	if( value.length ) {
		if( field.type === "email" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test( value ) ) return { error:field.label + " does not look like an email address." };
		if( field.type === "phone" ) {
			if( !/^\+?[0-9 ()./-]+$/.test( value ) || value.replace( /[^0-9]/g, "" ).length < 7 ) return { error:field.label + " does not look like a phone number." };
		}
		if( field.type === "choice" && !field.options.find( ( o )=>o.value === value ) ) return { error:field.label + " is not one of the choices." };
	}
	return { value };
}

// A change the USER asks for: only declared, visible, editable fields, checked by type.
// msg: { set:{key:value}, unset:[key], rev }.  Returns a patch for ServiceData.apply(), or { error }.
export function userPatch( fields, msg ) {
	const patch = { set:{}, unset:[] };
	if( "number" === typeof msg.rev ) patch.rev = msg.rev;
	const editable = ( key )=>fields.find( ( f )=>f.key === key && !f.hidden && f.editable );
	const set = ( msg.set && "object" === typeof msg.set && !( msg.set instanceof Array ) ) ? msg.set : {};
	for( const key in set ) {
		const field = editable( key );
		if( !field ) return { error:"\"" + key + "\" is not something you can change here." };
		if( field.type !== "list" ) {
			const r = checkValue( field, set[key] );
			if( r.error ) return r;
			if( r.value.length ) patch.set[key] = r.value; else patch.unset.push( key );
			continue;
		}
		if( !( set[key] instanceof Array ) ) return { error:field.label + " must be a list." };
		if( set[key].length > field.max ) return { error:field.label + " has too many entries (limit " + field.max + ")." };
		const rows = [];
		for( const row of set[key] ) {
			if( !row || "object" !== typeof row ) return { error:field.label + " has an entry that is not filled in." };
			const clean = {};
			let any = false;
			for( const sub of field.item ) {
				const r = checkValue( sub, row[sub.key] === undefined ? "" : row[sub.key] );
				if( r.error ) return r;
				clean[sub.key] = r.value;
				if( r.value.length ) any = true;
			}
			if( any ) rows.push( clean ); // a wholly blank row is just dropped
		}
		if( rows.length ) patch.set[key] = rows; else patch.unset.push( key );
	}
	for( const key of ( msg.unset instanceof Array ? msg.unset : [] ) ) {
		if( !editable( key ) ) return { error:"\"" + key + "\" is not something you can change here." };
		patch.unset.push( key );
	}
	if( !Object.keys( patch.set ).length && !patch.unset.length ) return { error:"Nothing to change." };
	return patch;
}

// ---- which domains a profile page may be shown ----------------------------------------
// The profile editor runs in whatever page opened it.  The login server's own page shows
// everything; a page on some other host only gets the domains that host belongs to
// (host "play.sideplayr.com" -> domain "sideplayr.com"), so one site's page cannot read
// what another site keeps.  `allow` is config.profileOrigins: { "<host>": [ "<domain>", ... ] | "*" }
// for hosts whose name does not say (development on localhost); the key "" is a
// connection that sent no Origin at all (not a browser).
export function originHost( origin ) {
	if( !origin || "string" !== typeof origin ) return "";
	try { return new URL( origin ).hostname.toLowerCase(); } catch( err ) { return ""; }
}
export function domainVisible( domain, origin, ownOrigin, allow ) {
	if( !domain ) return false;
	if( origin && ownOrigin && origin === ownOrigin ) return true;
	const host = originHost( origin );
	const name = String( domain ).toLowerCase();
	if( host && ( host === name || host.endsWith( "." + name ) ) ) return true;
	const listed = allow && allow[host];
	if( listed === "*" ) return true;
	if( listed instanceof Array ) return listed.some( ( d )=>String( d ).toLowerCase() === name );
	return false;
}
