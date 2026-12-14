
// Information a service keeps against a user's account.
//
// Three levels, each its own record:
//   "domain"  (the default) shared by every service of one domain
//   "org"     shared by every service of every domain of one organization
//   "service" private to one service
// A service only ever names a user by the domain UID it was handed; the other two records
// are reached through that one, so their own keys are never given out.
//
// The domain record: one per user per DOMAIN, keyed by the same UID the service is handed when it is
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
	scope = "domain"; // "domain" | "org" | "service"
	owner = null;     // the organization's name, or the service's name
	// domain record: { org:<key of the org record>, service:{ <service name>:<key> } }
	// org record:    { domains:{ <domain name>:<that domain's UID for this user> } }
	links = null;
	// after two accounts were merged: this record was folded into that one (reads and writes
	// follow it), and the ids that now lead to this record
	mergedInto = null;
	aliases = null;

	constructor() {
		super( l.storage );
	}

	// the id a service of `domain` knows `user` by
	static uid( user, domain ) {
		return ( user.keys && user.keys[domain] ) || sack.SaltyRNG.id( user.userId + "@" + domain );
	}

	// the record stored under exactly this id
	static async raw( UID ) {
		if( !UID || "string" !== typeof UID ) return null;
		return ( await l.serviceData.get( UID ) ) || null;
	}

	// the record this id leads to: an id from before a merge leads to the record it was folded into
	static async get( UID ) {
		let record = await ServiceData.raw( UID );
		for( let n = 0; record && record.mergedInto && n < 8; n++ ) record = await ServiceData.raw( record.mergedInto );
		return record;
	}

	// set by the server: ( domain, from, to ) when a domain's record for a user was folded into another
	static onMerged = null;

	// Called when a user is authorized into a service: records may only be written for a
	// UID that was really issued, so a service cannot fill the store with invented keys.
	// where: { org:<organization name>, service:<service name> } also makes the records
	// of those levels, and ties them to the domain record.
	static async ensure( user, domain, where ) {
		await absorb( user, domain, where );
		const UID = ServiceData.uid( user, domain );
		const record = ( await ServiceData.get( UID ) ) || ( await make( UID, "domain", domain, null ) );
		if( !where ) return record;
		let changed = false;
		if( !record.links ) { record.links = { org:null, service:{} }; changed = true; }
		if( where.org && !record.links.org ) {
			const key = ( user.keys && user.keys["org:" + where.org] ) || sack.SaltyRNG.id( user.userId + "@org:" + where.org );
			const org = ( await ServiceData.get( key ) ) || ( await make( key, "org", null, where.org ) );
			if( !org.links ) org.links = { domains:{} };
			if( org.links.domains[domain] !== UID ) { org.links.domains[domain] = UID; await org.store(); }
			record.links.org = key;
			changed = true;
		}
		if( where.service && !record.links.service[where.service] ) {
			const key = sack.SaltyRNG.id( user.userId + "@" + where.service + "@" + domain );
			if( !( await ServiceData.get( key ) ) ) await make( key, "service", domain, where.service );
			record.links.service[where.service] = key;
			changed = true;
		}
		if( changed ) await record.store();
		return record;
	}

	// the record of another level that belongs with this domain record, or null
	async level( scope, asker ) {
		if( !scope || scope === "domain" ) return this;
		if( !this.links ) return null;
		if( scope === "org" ) {
			const org = asker.org && this.links.org && await ServiceData.get( this.links.org );
			return ( org && org.scope === "org" && org.owner === asker.org ) ? org : null;
		}
		if( scope === "service" ) {
			const key = asker.service && this.links.service && this.links.service[asker.service];
			const mine = key && await ServiceData.get( key );
			return ( mine && mine.scope === "service" && mine.owner === asker.service ) ? mine : null;
		}
		return null;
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

// ---- accounts that were merged ------------------------------------------------------
// What an absorbed account kept is brought in one domain (and one organization) at a time,
// the first time the surviving account is seen there:
//   only the absorbed account had a record -> the survivor uses that record and its id from
//     now on (user.keys), so the services of that domain see no change at all;
//   both had one -> the absorbed record is folded into the survivor's (values the survivor
//     already has win), its id keeps working as an alias, and the domain's services are told.
async function fold( into, from ) {
	into.data = Object.assign( {}, from.data, into.data );
	into.rev++;
	into.updated = new Date();
	into.aliases = [ ...( into.aliases || [] ), from.UID, ...( from.aliases || [] ) ];
	from.mergedInto = into.UID;
	await from.store();
	await into.store();
}

async function foldLevel( mine, theirs, scope ) {
	if( scope === "org" ) {
		mine.links = { domains:Object.assign( {}, theirs.links && theirs.links.domains, mine.links && mine.links.domains ) };
	} else {
		if( !mine.links ) mine.links = { org:null, service:{} };
		const a = mine.links, b = theirs.links;
		if( b ) {
			if( !a.org && b.org ) a.org = b.org;
			for( const name in ( b.service || {} ) ) {
				if( !a.service[name] ) { a.service[name] = b.service[name]; continue; }
				const ra = await ServiceData.raw( a.service[name] ), rb = await ServiceData.raw( b.service[name] );
				if( ra && rb && ra !== rb && !rb.mergedInto ) await fold( ra, rb );
			}
		}
	}
	await fold( mine, theirs );
}

async function absorb( user, domain, where ) {
	const list = user.absorbed;
	if( !( list instanceof Array ) || !list.length ) return;
	if( !user.keys ) user.keys = {};
	if( !user.folded ) user.folded = {};
	const steps = [ { name:domain, scope:"domain", keyOf:( id )=>id + "@" + domain } ];
	if( where && where.org ) steps.push( { name:"org:" + where.org, scope:"org", keyOf:( id )=>id + "@org:" + where.org } );
	const told = [];
	let changed = false;
	for( const step of steps ) {
		for( let n = user.folded[step.name] || 0; n < list.length; n++ ) {
			const was = list[n];
			const theirs = await ServiceData.raw( ( was.keys && was.keys[step.name] ) || sack.SaltyRNG.id( step.keyOf( was.userId ) ) );
			if( !theirs || theirs.mergedInto ) continue;
			const mine = await ServiceData.raw( user.keys[step.name] || sack.SaltyRNG.id( step.keyOf( user.userId ) ) );
			if( !mine ) user.keys[step.name] = theirs.UID;
			else if( mine !== theirs && !mine.mergedInto ) {
				await foldLevel( mine, theirs, step.scope );
				if( step.scope === "domain" ) told.push( { from:theirs.UID, to:mine.UID } );
			}
		}
		if( user.folded[step.name] !== list.length ) { user.folded[step.name] = list.length; changed = true; }
	}
	if( changed ) await user.store();
	if( ServiceData.onMerged ) for( const t of told ) {
		try { ServiceData.onMerged( domain, t.from, t.to ); } catch( err ) { console.log( "merge notice failed:", err ); }
	}
}

async function make( UID, scope, domain, owner ) {
	const record = new ServiceData();
	record.UID = UID;
	record.scope = scope;
	record.domain = domain;
	record.owner = owner;
	await record.store();
	await l.serviceData.set( UID, record );
	return record;
}

// ---- what the service socket asks for -------------------------------------------------
// `asker` is the service that is asking: { domain, org, service } names, from its
// registration, never from the message (a bare domain name is accepted too).
// msg.scope picks the level: "domain" (default), "org" or "service".
// Both answer with the message to send back; r.record is the record that was used.

async function recordFor( asker, msg ) {
	if( "string" === typeof asker ) asker = { domain:asker };
	if( !asker || !asker.domain ) return { error:"This connection has not registered a service yet." };
	const scope = msg.scope || "domain";
	if( scope !== "domain" && scope !== "org" && scope !== "service" ) return { error:"Unknown level \"" + scope + "\"." };
	const base = await ServiceData.get( msg.UID );
	// same answer for 'no such user' and 'not yours', so a UID cannot be probed; the keys of
	// the org and service records are not UIDs and are refused here too
	if( !base || ( base.scope || "domain" ) !== "domain" || base.domain !== asker.domain ) return { error:"No such user for this service." };
	const record = await base.level( scope, asker );
	if( !record ) return { error:"Nothing is kept at that level for this user." };
	return { record, base, scope };
}

// the answer names the user by the UID the service knows, whichever record it came from
const answer = ( msg, r, more )=>Object.assign( { op:"data", id:msg.id }, more, { UID:msg.UID, scope:r.scope || msg.scope || "domain" } );

export async function serviceGetData( asker, msg ) {
	const r = await recordFor( asker, msg );
	if( r.error ) return answer( msg, r, { ok:false, error:r.error } );
	return Object.assign( answer( msg, r, { ok:true, rev:r.record.rev, data:r.record.data } ), { record:r.record } );
}

export async function serviceSetData( asker, msg ) {
	const r = await recordFor( asker, msg );
	if( r.error ) return answer( msg, r, { ok:false, error:r.error } );
	const result = await r.record.apply( msg );
	return Object.assign( answer( msg, r, result ), { record:r.record } );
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
// scope:"org" keeps the value once for the whole organization, scope:"service" keeps it for
// the declaring service alone; without it the value is the domain's.

const FIELD_TYPES = [ "text", "phone", "email", "choice", "list" ];
const MAX_TEXT = 200;
const MAX_ROWS = 50;

function normalizeField( f, inList ) {
	if( !f || "object" !== typeof f || "string" !== typeof f.key || !f.key ) return null;
	const type = FIELD_TYPES.includes( f.type ) ? f.type : "text";
	if( inList && type === "list" ) return null; // one level of list is enough
	const field = { key:f.key, label:String( f.label || f.key ), type
		, scope: ( !inList && ( f.scope === "org" || f.scope === "service" ) ) ? f.scope : "domain"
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
// names: the service each profile came from, for the fields a service keeps to itself
export function mergeFields( profiles, names ) {
	const fields = [];
	profiles.forEach( ( profile, n )=>{
		if( !( profile instanceof Array ) ) return;
		for( const f of profile ) {
			const field = normalizeField( f, false );
			if( !field || fields.find( ( x )=>x.key === field.key ) ) continue;
			if( field.scope === "service" ) {
				if( !names || !names[n] ) continue; // nobody to keep it for
				field.service = names[n];
			}
			fields.push( field );
		}
	} );
	return fields;
}

// A patch from userPatch(), divided by the record each field lives in:
// [ { scope, service, set, unset, rev? } ]; the domain's part (which carries rev) is first.
export function splitPatch( fields, patch ) {
	const parts = [];
	const part = ( key )=>{
		const field = fields.find( ( x )=>x.key === key ) || { scope:"domain" };
		let p = parts.find( ( x )=>x.scope === field.scope && x.service === ( field.service || null ) );
		if( !p ) parts.push( p = { scope:field.scope, service:field.service || null, set:{}, unset:[] } );
		return p;
	};
	for( const key in patch.set ) part( key ).set[key] = patch.set[key];
	for( const key of patch.unset ) part( key ).unset.push( key );
	parts.sort( ( a, b )=>( a.scope === "domain" ? 0 : 1 ) - ( b.scope === "domain" ? 0 : 1 ) );
	if( "number" === typeof patch.rev && parts.length && parts[0].scope === "domain" ) parts[0].rev = patch.rev;
	return parts;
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
