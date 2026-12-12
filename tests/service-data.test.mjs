// What a service keeps against a user: storage level.
//
//   node --import sack.vfs/import tests/service-data.test.mjs
//
// Runs against a temporary sqlite file, never the live database.  The script runs
// itself a second time on the same file to prove the record comes back from storage.

import {sack} from "sack.vfs"
import {ObjectStorage} from "sack.vfs/object-storage"
import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import fs from "node:fs"
import {spawnSync} from "node:child_process"
import {UserDb, User, ServiceData, go} from "../server/userDb.mjs"
import {serviceGetData, serviceSetData, domainVisible, mergeFields, userPatch, userView} from "../server/db/ServiceData.mjs"

const phase2 = process.argv[2] === "reload";
const dbFile = phase2 ? process.argv[3] : path.join( os.tmpdir(), "udb-service-data-" + process.pid + "-" + Date.now() + ".db" );

const storage = new ObjectStorage( sack.DB( dbFile ) );
await UserDb.hook( storage );
await go;

let failed = 0;
async function test( name, fn ) {
	try { await fn(); console.log( "ok   -", name ); }
	catch( err ) { failed++; console.log( "FAIL -", name, "\n", err ); }
}

if( !phase2 ) {
	const user = await User.addUser( "Pat Player", "pat-account", "hash-of-email", "hash-of-pass" );
	const other = await User.addUser( "Sam Other", "sam-account", "hash-of-email-2", "hash-of-pass" );
	let UID = null;

	await test( "a record exists once the user is authorized into a domain", async ()=>{
		const record = await ServiceData.ensure( user, "sideplayr.com" );
		UID = record.UID;
		assert.equal( UID, ServiceData.uid( user, "sideplayr.com" ) );
		assert.equal( record.rev, 0 );
		assert.deepEqual( record.data, {} );
		assert.equal( await ServiceData.ensure( user, "sideplayr.com" ), record, "ensure twice gives the same record" );
	} );

	await test( "the UID differs per domain and per user, and is not the account id", async ()=>{
		assert.notEqual( UID, ServiceData.uid( user, "d3x0r.org" ) );
		assert.notEqual( UID, ServiceData.uid( other, "sideplayr.com" ) );
		assert.notEqual( UID, user.userId );
	} );

	await test( "set stores readable values; strings keep leading zeros", async ()=>{
		const r = await serviceSetData( "sideplayr.com", { id:"1", UID, set:{ first:"Pat", last:"Player", phone:"+17025550100"
			, cards:[ { property:"south-point", number:"000123450" } ] } } );
		assert.equal( r.op, "data" ); assert.equal( r.id, "1" );
		assert.equal( r.ok, true ); assert.equal( r.rev, 1 );
		assert.equal( r.data.cards[0].number, "000123450" );
		const g = await serviceGetData( "sideplayr.com", { id:"2", UID } );
		assert.equal( g.ok, true ); assert.equal( g.rev, 1 );
		assert.equal( g.data.first, "Pat" );
		assert.strictEqual( g.data.cards[0].number, "000123450" );
	} );

	await test( "set merges, unset removes", async ()=>{
		const r = await serviceSetData( "sideplayr.com", { UID, set:{ email:"pat@example.com" }, unset:[ "last" ] } );
		assert.equal( r.ok, true ); assert.equal( r.rev, 2 );
		assert.equal( r.data.first, "Pat" );
		assert.equal( r.data.email, "pat@example.com" );
		assert.equal( "last" in r.data, false );
	} );

	await test( "a stale rev is refused and the current record comes back", async ()=>{
		const r = await serviceSetData( "sideplayr.com", { UID, rev:1, set:{ first:"Overwritten" } } );
		assert.equal( r.ok, false ); assert.equal( r.conflict, true );
		assert.equal( r.rev, 2 ); assert.equal( r.data.first, "Pat" );
		const ok = await serviceSetData( "sideplayr.com", { UID, rev:2, set:{ first:"Patricia" } } );
		assert.equal( ok.ok, true ); assert.equal( ok.rev, 3 );
	} );

	await test( "a service of another domain cannot read or write the record", async ()=>{
		const g = await serviceGetData( "elsewhere.example", { UID } );
		assert.equal( g.ok, false ); assert.equal( "data" in g, false );
		const s = await serviceSetData( "elsewhere.example", { UID, set:{ first:"Mallory" } } );
		assert.equal( s.ok, false );
		assert.equal( ( await serviceGetData( "sideplayr.com", { UID } ) ).data.first, "Patricia" );
	} );

	await test( "an unregistered socket, and an invented UID, are refused", async ()=>{
		assert.equal( ( await serviceGetData( null, { UID } ) ).ok, false );
		assert.equal( ( await serviceSetData( "sideplayr.com", { UID:"made-up", set:{ a:1 } } ) ).ok, false );
		assert.equal( ( await serviceGetData( "sideplayr.com", { UID:{ not:"a string" } } ) ).ok, false );
		assert.equal( await ServiceData.get( "made-up" ), null, "nothing was created for the invented UID" );
	} );

	await test( "oversized data is refused and nothing changes", async ()=>{
		const r = await serviceSetData( "sideplayr.com", { UID, set:{ blob:"x".repeat( 20000 ) } } );
		assert.equal( r.ok, false ); assert.equal( r.rev, 3 );
		assert.equal( "blob" in ( await serviceGetData( "sideplayr.com", { UID } ) ).data, false );
	} );

	await test( "a profile page only sees the sites its own host belongs to", async ()=>{
		const own = "https://login.example:8089";
		assert.equal( domainVisible( "sideplayr.com", own, own, null ), true, "the login server's own page sees everything" );
		assert.equal( domainVisible( "sideplayr.com", "https://sideplayr.com:8099", own, null ), true );
		assert.equal( domainVisible( "sideplayr.com", "https://play.sideplayr.com", own, null ), true );
		assert.equal( domainVisible( "sideplayr.com", "https://notsideplayr.com", own, null ), false, "a look-alike host is not a subdomain" );
		assert.equal( domainVisible( "sideplayr.com", "https://sideplayr.com.evil.example", own, null ), false );
		assert.equal( domainVisible( "sideplayr.com", "https://other.example", own, null ), false );
		assert.equal( domainVisible( "sideplayr.com", "", own, null ), false, "no Origin, no details" );
		assert.equal( domainVisible( "sideplayr.com", "not a url", own, null ), false );
		const allow = { localhost:[ "sideplayr.com" ], "dev.box":"*" };
		assert.equal( domainVisible( "sideplayr.com", "http://localhost:8099", own, allow ), true );
		assert.equal( domainVisible( "d3x0r.org", "http://localhost:8099", own, allow ), false );
		assert.equal( domainVisible( "d3x0r.org", "http://dev.box", own, allow ), true );
	} );

	await test( "declared fields: first declaration wins, bad ones are dropped, the user's view and edits are limited", async ()=>{
		const fields = mergeFields( [ [ { key:"first", label:"First" }, { key:"secret", hidden:true }, { nokey:1 }, { key:"bad", type:"list" } ]
			, null, [ { key:"first", label:"Other label" }, { key:"tier", editable:false } ] ] );
		assert.deepEqual( fields.map( ( f )=>f.key ), [ "first", "secret", "tier" ] );
		assert.equal( fields[0].label, "First" );
		const view = userView( fields, { first:"Pat", secret:"s", tier:"gold", undeclared:"u" } );
		assert.deepEqual( view.data, { first:"Pat", tier:"gold" } );
		assert.deepEqual( userPatch( fields, { set:{ first:"  Pat  " } } ).set, { first:"Pat" } );
		assert.deepEqual( userPatch( fields, { set:{ first:"" } } ).unset, [ "first" ], "clearing a field removes it" );
		for( const set of [ { secret:"x" }, { tier:"x" }, { undeclared:"x" }, { first:12 } ] ) assert.ok( userPatch( fields, { set } ).error );
		assert.ok( userPatch( fields, {} ).error );
	} );

	await test( "the organization's and a service's own records hang off the domain record", async ()=>{
		const who = { org:"Sideplayr", service:"promo" };
		const base = await ServiceData.ensure( user, "sideplayr.com", who );
		assert.equal( base.UID, UID, "the same domain record" );
		assert.equal( base.rev, 3, "making the other levels does not count as a change" );
		const w = await serviceSetData( Object.assign( { domain:"sideplayr.com" }, who ), { UID, scope:"org", set:{ member:"0077" } } );
		assert.equal( w.ok, true, w.error );
		await serviceSetData( Object.assign( { domain:"sideplayr.com" }, who ), { UID, scope:"service", set:{ seen:"3" } } );
		const other = await ServiceData.ensure( user, "other.example", { org:"Sideplayr", service:"promo" } );
		assert.equal( ( await serviceGetData( { domain:"other.example", org:"Sideplayr", service:"promo" }, { UID:other.UID, scope:"org" } ) ).data.member, "0077", "one record for the organization" );
		assert.deepEqual( ( await serviceGetData( { domain:"other.example", org:"Sideplayr", service:"promo" }, { UID:other.UID, scope:"service" } ) ).data, {}, "a same-named service of another domain has its own" );
		assert.equal( ( await serviceGetData( { domain:"sideplayr.com", org:"Somebody Else", service:"promo" }, { UID, scope:"org" } ) ).ok, false, "a service of another organization is refused" );
		assert.equal( ( await serviceGetData( "sideplayr.com", { UID:base.links.org } ) ).ok, false, "the organization record's own key is not a UID" );
	} );

	await test( "the record survives a restart (second process, same file)", async ()=>{
		// give the store a moment to finish its writes before another process opens the file
		await new Promise( ( res )=>setTimeout( res, 500 ) );
		const child = spawnSync( process.execPath, [ ...process.execArgv, process.argv[1], "reload", dbFile, UID ], { encoding:"utf8" } );
		if( child.status !== 0 ) console.log( child.stdout, child.stderr );
		assert.equal( child.status, 0 );
	} );

	try { fs.unlinkSync( dbFile ); } catch( err ) { /* sqlite may still hold it on windows; it is in the temp folder */ }
	console.log( failed ? ( failed + " FAILED" ) : "all passed" );
	process.exit( failed ? 1 : 0 );
} else {
	const UID = process.argv[4];
	const g = await serviceGetData( "sideplayr.com", { UID } );
	assert.equal( g.ok, true, "record found after reload" );
	assert.equal( g.rev, 3 );
	assert.equal( g.data.first, "Patricia" );
	assert.strictEqual( g.data.cards[0].number, "000123450" );
	const who = { domain:"sideplayr.com", org:"Sideplayr", service:"promo" };
	assert.equal( ( await serviceGetData( who, { UID, scope:"org" } ) ).data.member, "0077", "the organization's record after reload" );
	assert.equal( ( await serviceGetData( who, { UID, scope:"service" } ) ).data.seen, "3", "the service's own record after reload" );
	const user = await UserDb.getUser( "pat-account" );
	assert.ok( user, "account found after reload" );
	assert.equal( ( await ServiceData.ensure( user, "sideplayr.com" ) ).rev, 3, "ensure finds the stored record, does not replace it" );
	process.exit( 0 );
}
