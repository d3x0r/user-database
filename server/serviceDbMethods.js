// this is loaded with parameters...
//   (in a context that has ws, and opts)
// (Import,on,PORT)
const _debug_location = false;
const debug = process.env.UDB_DEBUG ? console.log.bind( console ) : ()=>{}; // tracing; set UDB_DEBUG=1 to see it

//const ws = this;
//console.log( "Extend this websocket:", this );
//console.log( "Service extension:", process.cwd() );

const serviceConfig = (await (Import( ((process.platform=="win32")?"file://":"")+process.cwd()+"/config.service.jsox").catch((err)=>{return {default:{addresses:[],interfaces:[], internal_addresses:[],internal_interfaces:[]}}}))).default;
const configPath = opts.configPath || "";

const os = await Import( "os" );
const sackModule = await Import( "sack.vfs" );
const {Events} = await Import( "sack.vfs/Events" );
const sack = sackModule.sack;
const JSOX = sack.JSOX;
const disk = sack.Volume();
// my path is poorly defined here...
const srvc = disk.exists( configPath + "service.jsox" ) && sack.JSOX.parse( sack.Volume.readAsString( configPath + "service.jsox" ) );
if( srvc ) srvc.badges = srvc && disk.exists( configPath + "service.badges.jsox" ) && sack.JSOX.parse( sack.Volume.readAsString( configPath + "service.badges.jsox" ) );
// fields this service keeps against a user; optional
if( srvc ) srvc.profile = ( disk.exists( configPath + "service.profile.jsox" ) && sack.JSOX.parse( sack.Volume.readAsString( configPath + "service.profile.jsox" ) ) ) || null;
let mySID = srvc.badges 
		&& ( ( disk.exists( configPath + "fs/mySid.jsox" ) && sack.Volume.readAsString( configPath + "fs/mySid.jsox" ) )
		   || ( disk.exists( configPath + "mySid.jsox" ) && sack.Volume.readAsString( configPath + "mySid.jsox" ) ) );

if( !srvc ) {
	console.log( "Service definition not found... (service.jsox)" );
console.log( 
`// This file describes the organization and application
// names are used to register services provided with login.

{
	org : "Freedom Collective",
	domain : "d3x0r.org",
	service : "login",
	description : "User Login Service",
}
` );


}
else if( !srvc.badges ) {
	console.log( "Badge definition not found for oranization...(service.badges.jsox)" );
console.log( 
`
{
	edit : { name: "Edit Permissions",
        		description: "Ability to view organizational permissions"
        	},
	ban : { name: "Ban User",
        		description: "Set status on user accounts for banning"
        	},
	token : { name: "Ban User",
        		description: "Set status on user accounts for banning"
        	},
}` );
}
const SaltyRNGModule = await Import( "@d3x0r/srg2" );
const SaltyRNG = SaltyRNGModule.SaltyRNG;

const l = {
	badges : [],
};

const config = {
       	interfaces: []  // who I am...
       	, internal_interfaces: []  // who I am...
	, addresses: []  // who I am...
	, internal_addresses: []  // who I am...
	, run: {
		 hostname: os.hostname()
		, defaults: { useIPv6 : false, include_localhost : false, dedupInterfaces: false }
	},
}

const loc = getLocation(); 

srvc.loc = loc;
srvc.addr = config.addresses;
srvc.iaddr = config.internal_addresses;
srvc.port = opts.port ;
//console.log( " ------------- Initialized Service Params ------------- ", srvc)

function registered( socket,msg ) {
	// record accepted Service ID resulting from registration.
	if( msg.ok ) {
		// where browsers reach the login server, when it says; null means "the address I dialled"
		socket.publicUrls = ( msg.publicUrls instanceof Array && msg.publicUrls.length ) ? msg.publicUrls : null;
		// srvc result ok?
		//console.trace( "did I get SID?", msg, disk );
		if( mySID === msg.sid ){
			mySID = msg.sid;
			disk.write( "fs/mySid.jsox", msg.sid );
		}
		//console.log( "issue registered connect here..." );
		socket.on( "connect", true );
	} else {
		console.log( "Failed to register Self" );
	}
}

const events = {};

// ---- data this service keeps against its users --------------------------------------
// UID is what the expect message named the user by.  Both resolve with
// { ok, UID, rev, data } (ok:false carries `error`, and `conflict` when `rev` was stale).
const dataPending = new Map();
function dataRequest( msg ) {
	return new Promise( (res,rej)=>{
		msg.id = SaltyRNG.Id();
		const timer = setTimeout( ()=>{ dataPending.delete( msg.id ); rej( new Error( "Login server did not answer " + msg.op ) ); }, 15000 );
		dataPending.set( msg.id, { res, timer } );
		socket.send( msg );
	} );
}
// scope is the level: "domain" (default; shared by the domain's services), "org" (shared by
// the whole organization) or "service" (this service's own).  The answer carries it back.
socket.getData = function( UID, scope ) { return dataRequest( { op:"getData", UID, scope } ); };
// patch is { set:{key:value}, unset:[key], rev } ; a plain object of values is taken as `set`
socket.setData = function( UID, patch, scope ) {
	patch = patch || {};
	if( !( "set" in patch ) && !( "unset" in patch ) ) patch = { set:patch };
	return dataRequest( { op:"setData", UID, scope, set:patch.set, unset:patch.unset, rev:patch.rev } );
};

socket.processMessage = function( msg ) {
	//console.trace( "ServiceDbMethods handle message:", msg );
	if( msg.op === "register" ) {
		registered( socket, msg );
		return true;
	} else if( msg.op === "expect" ) {
		// this looks like just a reply.
		// the message calls on("expect", msg ) in order
		// to get a unique key to send to the connecting client.
		//console.log( "Sending ON request to get result" );
		// on returns an array of all the results of registered expect handlers...
		// it used to return a single value, but all in the chain may return a different value.
		// registration order is not guaranteed except by luck of first come first register.
		socket.send( {op:'expect', id:msg.id
					, addr:{ addr:srvc.addr, port:srvc.port }
					, key:on( "expect", msg ) } );
		return true;
	} else if( msg.op === "data" ) {
		const pend = dataPending.get( msg.id );
		if( pend ) { dataPending.delete( msg.id ); clearTimeout( pend.timer ); pend.res( msg ); }
		return true;
	} else if( msg.op === "userMerged" ) {
		// two accounts became one: the user known here as msg.from is now msg.to.
		// msg.from still works for getData/setData; rows kept under it belong with msg.to.
		on( "userMerged", msg );
		socket.on( "userMerged", msg );
		return true;
	} else if( msg.op === "dataChanged" ) {
		// the user (or another service of this domain) changed the record
		on( "dataChanged", msg );
		socket.on( "dataChanged", msg );
		return true;
	} else {
		console.log( "Unhandled message from login server:", msg );
	}
}

if( srvc instanceof Array ) {
	// this might be an option; but then there would have to be multiple badge files; or badges with orgs
	//org.forEach( registerOrg );
} else if( srvc ) 
	this.service = registerService( srvc, srvc.badges ).then( (s)=>{
		debug( "Service register resolved:", s );
		return s;
	} );

function registerService( srvc ) {
	//console.log( "Registering service(sid,name,desc):", mySID, srvc.service, srvc.description );
	socket.send( { op:"register", sid:mySID, svc:srvc } );
	const p = {p:null,res:null,rej:null};
	p.p = new Promise((res,rej)=>{p.res=res;p.rej=rej});
	return p.p;
}



//--------------------------------------------------


function getLocation() {
	const here = { 
		dir : process.cwd(),
		name : os.hostname(),
		macs : []
	};
	let i = os.networkInterfaces();
	const i2 = [];

	// sort interfaces by mac address
	for( var int in i ) {
        	var placed = false;
        	for( var int2 in i2 ) {
                	//2console.log( "is ", i2[int2][0].mac, " < ", i[int][0].mac );
                	if( i2[int2][0].mac > i[int][0].mac ) {
            			//console.log( "unshifted?" );
                                i2.splice( int2, 0, i[int] );
                                placed = true;
                                break;
                        }
                }
                if( !placed )
                	i2.push( i[int] );
        }
        i = i2;
        //console.log( "Should be sorted here.", i2 );
        config.internal_addresses = [];
        config.addresses = [];
	for( var int of i ) { 
		let added; added = 0; 
		let isLocal = false;
		const skipped = [];
		int.forEach( checkAddr );
		function checkAddr(i) {
			//console.log( "i:", i );
			if( i.family == "IPv6" ) {
				_debug_location && console.log( "check ipv6 interface:", i );
				if( i.address.startsWith( 'fe80' ) )
					;	
				else if( 
				    i.address.startsWith( 'dc00' )
					 ) {
					//console.log( "Applying this interface as address...", i );
					if( !isLocal )  {
						skipped.push( i );
					} else {
						//console.log( "So it's already known local... so... mark firewall target" );
						config.addresses.push( i );
						config.internal_addresses.push( i );
					}
								
					
				}
				else if( i.address === "::1"   // do allow ip6 localhost
					) {
					//if( !config.run.defaults.include_localhost ) return;
					// allow localhost as either a external or internal....
					if( !isLocal ) 
						skipped.push( i );
					else {
						config.addresses.push( i );
						config.internal_addresses.push( i );
					}
				}
				//config.interfaces.push( i );
				else if( true /*config.run.defaults.useIPv6*/ )
					if( !i.cidr.endsWith( "/128" ) )
					if( !isAddrLocal( i.address ) ) {
						_debug_location && console.log( "public ipvt?", i.address );
						config.addresses.push( i );
						config.interfaces.push( i );
						//console.log( "is external v6", config.addresses );
					} else {
						if( !isLocal ) {
							_debug_location && console.log( "is local v6", i.address );
							config.internal_addresses.push( i );
							config.internal_interfaces.push( i );
						}
					}
				added |= 2;
			} else {
				_debug_location && console.log( "v4:", i.address );
				if( i.address === "127.0.0.1" ) {
					//if( !config.run.defaults.include_localhost )
					return;
				}
				else 
					if( !isAddrLocal( i.address ) ) {
						_debug_location && console.log( "is NOT local:", isLocal );
						config.addresses.push( i );
						config.interfaces.push( i );
					} else {
						isLocal = true;
						_debug_location && console.log( "is local:", isLocal );
						config.internal_addresses.push( i );
						config.internal_interfaces.push( i );
					}
				added |= 1;
			}

			//added = true;
			//here += i.mac
		} 

		if( isLocal ) {
			_debug_location && console.log( "Redo some skipped ones", skipped.length );
			skipped.forEach( checkAddr );
		}
		if( added & 3 ) 
			if( !here.macs.find( m=>(m===int[0].mac) ) )
				here.macs.push( int[0].mac )
	}
	// move localhost address last.
	//console.log( "internal:", config.internal_addresses )

	if( config.internal_addresses.length && config.internal_addresses[0].address == "::1" ) {
		var save = config.internal_addresses[0];
		config.internal_addresses.splice( 0, 1 );
		config.internal_addresses.push( save );
	}

	//console.log( "Usable addresses:", config.addresses, "internal:", config.internal_addresses, "here:", here, "JSOX(here):", JSOX.stringify( here ) );

	//here = "/home/chatment/kcore00:00:00:00:00:000c:c4:7a:7f:93:500c:c4:7a:7f:93:500c:c4:7a:7f:93:510c:c4:7a:7f:93:51";
	//console.log( "here is:", here,  idGen.regenerator( here ) );
	return sack.id( JSOX.stringify( here ) );
	

	function isAddrLocal(address) {
		//console.log( "Test address:", address );
		if( address.startsWith( "::ffff:" ) ) { // ::ffff:192.168.173.13
			address = address.substr( 7 );
		}
                if( address.startsWith( "::" ) && address.includes( "." ) ) {
                	address = address.substr( 2 );
                }
		if( address.startsWith( "192.168" )
			|| ["172.16.", "172.17.", "172.18.", "172.19.", "172.20.", "172.21.", "172.22.", "172.23.",
		        "172.24.", "172.25.", "172.26.", "172.27.", "172.28.", "172.29.", "172.30.", "172.31."].find( prefix=>address.startsWith( prefix ) )
			||address.startsWith( "10." ) )
			return true;
		if( address.startsWith( 'fe80' ) )
			return true;
		if( address === "::1" ) 
			return true;
		return false;
	}


}



