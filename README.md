
# User Database Service

This is a federated user login service.

Other sign-in providers (Google, Microsoft, Yahoo, Facebook, or anything that speaks OpenID Connect) are
switched on in `config.jsox`; see [Sign-in providers](#sign-in-providers).

User information is stored as opaquely as possible.  The User's Display name is visible, but then it's meant to be
visible to everyone anyway.  The users account name is kept in a non-reversible hash, same with the users email, and password.

User email isn't needed for the system other than account recovery; at which point the UI will be asking the user for their email.  The email can be found
by hashing the the provided email, and looking up the account record; at which point data can be updated, or the email, now available from the user, can be
used to send an email confirmation link. The User's email otherwise is not needed, since any notifications they would receive would be from applications 
connecting to services which this works as a go-between for.

This tracks services more transparently.  Services are registered with an `org` which is used as a friendly name for the domain, or a collective name for
many domains; services also register a `domain` which is meant to be a genuine web domain, but there's really nothing yet enforcing that.
Services also provide their `service` name, which can be used to find them... a domain of d3x0r.org might have a `tron-lightcycle` service.  and a `description` for the service
which is to provide more information about the service.


## Running

This started as a possible heroku app; but there's no persistent storage that way. Which is why it evolved to being
able to work against databases instead of container storage, for which both are just as `key-data` stores.


`npm run start`

This starts user database server app...

The following environment variables control execution.

|name|value|
|----|----|
| PORT| port number to serve on defaults to ::0 |
| DSN | database connection to user(may be database or storage container backend |
| SSL_PATH | /etc/letsencrypt/live/... ; where the SSL certificate to serve TLS sould be sourced from reads /fullchain.pem and /privkey.pem |



## Usage


This serve HTML fragments with scripts.  Requests for resources may be done over a single websocket connection (this is experimental).

A Service that wants a user login, first connects to the user database server.  It defines the parameters for its service identity with files
in the current working directory when that process loads.  The service will not immediately exist or be tracked, and certain conditions may make idenifiers
for the service entirely invalid.  

The Service will serve an application to a browser, and part of that application will connect to the login server (with a different protocol?) and
be able to show forms to handle user entry; forms can be controlled with CSS (It is posssible to also serve entirely custom HTML fragments for the login form, and still use the login scripts).
So the browser application will do a login, and on success request a service.

If that service is new, and is pending registration, then the service is contacted, and its registration completes for a first time.  

If the service is already existing, or now exists, then the service is told to `expect(user)` that is it's given a unique identifier for the user for that service, the user name, 
and the service results with a unique identifier. The unique identifier is then sent to the user, with the address of the service to connect to (which may be different than `location`, but probably not).

The browser then makes a connection to the requested service, and sends the unique key the service sent.  All communications should be done over HTTPs.



## User Information

Users end up with a profile of services they have accessed, because services have badges that identify specific rights, and domains have sashes of badges that can be given to users.
The first user to connect to a service is identified as having created the sashes and badges, and gets a sash that has all badges.
Other users than the first get a default sash, with default badges.

When creating an account, the display name is kept clear, the account name is also kept in the clear (for indexing reasons?), the email and password are hashed before being sent to the server.
The server has no choice except to accept and store the hashes.

Sashes can be created by (anyone?), and any badges they have on any sashes they have can be put on the sash, and the sash given to a user.

Users, again, have a default sash, which can be reassigned to a new sash.  The login server itself is supposed to provide a service which 
allows such managment interfaces to work... this is an In-Dev feature, with not enough valid information on usage of the system.

![profile form with eome extra private data](assets/profile-form.png)


## Service Information

- org : organization the domain and service belongs to
- domain : a website domain sort of name; a valid hostname
- service : a name of a service to request
- description : a long description about the service meant to be read by humans.

- Badges : an array of available badges for the service.  Some services may have many permissions, some just have a few.
- Sashes : Sashes defined for the service.

All of the above information is kept in clear text in storage, and by usage.  This is all meant to be public information anyway,
although it's not nessecarily immdiately obvious, like Badges an Sashes.

## Service Data

A service can keep information against a user: a name to print, a phone number to send a code to, a
casino card number.  Unlike the account (whose account name, email and password are hashes), this is
kept readable, because the service has to use it.

A service never learns the account's own id.  When a user is sent to a service, the service is told to
expect them by a `UID` which is the same for every service of one domain and different in every other
domain; that `UID` is how the service names the user from then on.

There are three levels, each a separate record:

| level | `scope` | who shares it |
|---|---|---|
| domain | `"domain"` (the default) | every service of the domain |
| organization | `"org"` | every service of every domain of the organization |
| service | `"service"` | that one service only (all of its instances) |

A service asks for a level by name, always with the `UID` it was given.  It can only reach the record of
its own domain, its own organization and itself; the organization and service a request is for come
from how the service registered, never from the request.

``` js
import {UserDbRemote} from "@d3x0r/user-database-remote"

UserDbRemote.on( "expect", ( msg )=>{
	// msg.UID                          who this is, to this domain
	// msg.rev, msg.data                the domain's record
	// msg.levels.org.data              the organization's record
	// msg.levels.service.data          this service's own record
} );

const r = await UserDbRemote.getData( UID );                 // { ok, UID, scope, rev, data }
await UserDbRemote.setData( UID, { first:"Pat" } );           // plain values are set
await UserDbRemote.setData( UID, { set:{ tier:"gold" }, unset:[ "old" ], rev:r.rev } );
await UserDbRemote.setData( UID, { member:"0077" }, "org" );  // shared across the organization
await UserDbRemote.setData( UID, { seen:"12" }, "service" );  // this service's own

// someone else changed a record this service shares (another service, or the user)
UserDbRemote.on( "dataChanged", ( msg )=>{ /* msg.UID, msg.scope, msg.rev, msg.data */ } );
```

- Values are whatever JSOX can store; a record is limited to 16384 characters.
- `rev` counts changes.  Passing the `rev` that was read makes the write fail with `conflict:true` (and the
  current record) if someone else changed it in between; leave it out to just write.
- `ok:false` carries `error`.  A `UID` from another domain gets the same answer as one that does not exist.
- A change to the organization's record is announced to each domain's services by the `UID` that domain knows.

### What the user sees and edits

A service lists the fields a user may see in `service.profile.jsox`, beside its `service.jsox`.  The login
server's profile page (`/profile/`) draws them, one section per domain, and checks what the user enters.

``` js
[ { key:"first", label:"First name", type:"text" }
, { key:"phone", label:"Mobile phone", type:"phone", hint:"Used to send you a code." }
, { key:"tier",  label:"Status", type:"text", editable:false }     // shown, only a service may change it
, { key:"notes", label:"Staff notes", type:"text", hidden:true }   // never sent to the user
, { key:"member", label:"Member number", type:"text", scope:"org" }      // kept for the whole organization
, { key:"memo",  label:"Seat preference", type:"text", scope:"service" } // kept for this service alone
, { key:"cards", label:"Casino card", type:"list", item:[
      { key:"property", label:"Casino", type:"choice", options:[ { value:"south-point", label:"South Point" } ] }
    , { key:"number", label:"Player number", type:"text" } ] }
]
```

- `type` is `text`, `phone`, `email`, `choice` or `list` (rows of the fields in `item`).  What the user enters
  is stored as text, so a card number keeps its leading zeros.
- `max` bounds a text's length (default 200) or a list's rows (default 50).
- `scope` says which record holds the value; without it, the domain's.
- The fields of a domain's services are shown together; when two declare the same `key`, the first one's
  definition is used.
- A service may store keys it never declares.  The user neither sees nor changes those.

A service can put the same editor in its own page, limited to its own domain:

``` js
import { openProfile } from "/internal/profile.js";   // served by @d3x0r/user-database-remote
const editor = await openProfile( document.body );    // editor.show() / editor.hide()
```

A page only gets the domains its own host belongs to (a page on `play.example.com` sees `example.com`);
the login server's own page sees all of them.  For hosts whose name does not say, such as `localhost`
during development, list them in `config.jsox`:

``` js
profileOrigins: { "localhost": [ "example.com" ] }    // or "*" for every domain
```

## Letting services in

A service registers with an organization, a domain and a service name.  The first time a new organization
is named, the registration waits until a user asks for that service; that user then owns the organization,
the domain and the service, and wears the service's master sash.  Anyone may start an organization.

By default, anything registering into what already exists is let in the same way.  With

``` js
// config.jsox
requireApproval: true     // off unless set
approvalTimeout: 600      // seconds a request waits before it lapses; absent or 0 waits for good
approvalQuiet: 3600       // seconds a refused or lapsed request is not raised again
```

it has to be approved by someone who may grant it:

| what is new | who may approve | badge |
|---|---|---|
| a domain in an organization | the organization's owner | `grant-domain:<organization>` |
| a service in a domain | the domain's owner | `grant-service:<domain>` |
| an instance of a service | the service's owner | `grant-instance` |

- Whoever approves a domain or service becomes its owner.
- An instance that reconnects with the id it was given (kept in `fs/mySid.jsox` by the package) is not new.
  The login server's own service, connecting from the same machine, is never held.
- The badges are made by the login server; a service that declares a badge starting with `grant-` has it
  ignored.  Every service has `grant-instance`.  A service also carries its domain's and its organization's
  badge when the user who created it could already grant at that level, and from there they are handed out
  with the sash editor on the profile page like any other badge - but only by someone who could use the
  badge themself.
- A grant badge only counts on a sash of a service inside the domain or organization it names.

A request shows on the profile page (`/profile/`) of everyone who may settle it, under "Waiting for your
approval", with Approve and Refuse.  Pages that are open are told when it arrives and again when someone
settles it, the service goes away, or it lapses.  A refused or lapsed registration stays connected and
waiting, without asking again until `approvalQuiet` has passed (a held instance also has to register again).  A user who asks for a service that is
waiting gets `approval:true` in the failed reply.

## Sign-in providers

``` js
// config.jsox
providers: {
    google:    { clientId:"...", clientSecret:"..." }
  , microsoft: { clientId:"...", clientSecret:"...", enabled:false }  // configured, not offered
  , yahoo:     { clientId:"...", clientSecret:"...", create:false }   // only accounts that already added it
  , facebook:  { clientId:"...", clientSecret:"..." }
  // anything else that speaks OpenID Connect
  , works:     { label:"Works account", icon:"https://.../mark.svg"
               , authorize:"https://.../authorize", token:"https://.../token", issuer:"https://..."
               , clientId:"...", clientSecret:"..." }
}
```

A provider is offered when it has a `clientId` and is not `enabled:false`; the login form then shows a
"Sign in with ..." button for it.

No `clientSecret` is needed for a provider that publishes its signing keys (`jwks`; Google is set up
that way): it is asked for a signed identity directly, and the signature is checked here.  `google:{}`
is enough to offer Google with this server's built-in client id (or the older top-level
`google:{ clientId }`).  The redirect address still has to be registered with the provider.  Register `<this server>/auth/callback` with each provider as the
redirect address, and set `publicUrl` in `config.jsox` when the server is reached through a proxy that
adds TLS.

### Public address

`publicUrl:"https://login.example.com"` in `config.jsox` is where browsers reach this server;
`publicUrls:[ "https://a.example.com", "https://b.example.com" ]` names more than one public node
(`publicAddresses` / `publicAddress` are read the same way; an entry without a scheme is
taken as https).  Provider redirects go back to the address the page itself used, unless the single
`publicUrl` is set.  A service usually dials the server over localhost or a private
link, so the reply to its `register` carries the list as `publicUrls`, and the service hands those to
browsers instead of the address it dialled.  With neither set the field is left out.  Through
`@d3x0r/user-database-remote`: `UserDbRemote.publicUrls` (the list or null), `UserDbRemote.tower` (the
address dialled) and `UserDbRemote.loginUrls` (the list, or else the dialled address as http).

- The browser remembers the address each provider last signed it in with (`sack/udb/hints` in local
  storage) and sends it with the next sign-in, so someone with several accounts at a provider is not
  asked which every time.  Logging out forgets it; adding a sign-in from the profile page never sends
  it.  `hint:false` on a provider turns it off.
- The first sign-in makes an account; later ones open the same account.
- If the provider's verified email already belongs to an account, the sign-in is refused: the owner signs
  in with their password and adds the provider under "Sign-in methods" on the profile page.
- An account a provider made has no password until one is set on the profile page.
- A page that is not the login server's own, on its host, or on a registered domain is asked to confirm
  before it is signed in.

![login form with some providers example](assets/login-form.png)


## Merging accounts

Someone who signed in once with Google and once with Yahoo has two accounts, each named after the
sign-in that made it.  They become one under an account with a name of its own: the accounts a
provider made are linked beneath it, and it lists them.

**An account a provider made links nothing by itself.**  Its profile says `providerMade:true`.
Adding another sign-in from it still runs the popup, which proves the sign-in is theirs, but the reply
is `{ ok:false, needAccount:true }` and the sign-in is kept on the account as a thing to do
(`todo:[ { provider, label, as } ]` in the profile; `{ op:"dropLink", provider }` forgets one).  Nothing
else changes, and nobody is made to finish: both sign-ins go on opening what they always did.

**To finish, they choose an account name and a display name**: `{ op:"unify", account, name }` (a
`password` hash may be sent too; without one the account opens only by its sign-ins until a password
is set).  A new account is made under those names.  The provider-made account becomes part of it, and
so does every sign-in that was waiting, along with the account that sign-in used to open.  The profile
socket, and every login connection open as the old account, carry on as the new one.

**An account that already has its own name** links directly.  Adding a sign-in nobody uses just adds
it.  Adding one that already opens another account offers to merge that account in; the popup they
just completed is the proof.  (`{ op:"mergeStart", account, password }` names the other account by its
name and password instead.)  Either way nothing happens until `{ op:"mergeAccount" }` follows within
five minutes.

The named account survives; each account it took in records it as its parent, and the profile lists
them in `linked`.  It cannot be undone.

- **Sign-ins**: the other account's providers, and its account name and password, now open the
  surviving account.
- **Sashes**: the surviving account wears every sash the others wore.  Two for one service means the
  person is asked which to wear each time they go to that service, the way a manager who is also a
  cashier is.
- **What it started**: an organization, domain or service the other account started is the surviving
  account's to approve.
- **Service data** is brought in one domain at a time, when the merge happens for every service the
  account holds a sash for, and otherwise the first time the account is next seen in a domain:
  - only the merged account had used the domain: the surviving account takes over that record *and
    its UID*, so the domain's services see the same user as before;
  - both had: the surviving account's UID stays, the other record's values fill in what its record
    lacks (the same for the organization's and each service's own record), and the old UID keeps
    working for `getData` / `setData`.

A service cannot have its own tables fixed for it, so it is told: connected services of the domain get
`{ op:"userMerged", from:<old UID>, to:<UID> }`, and from then on every `expect` for that user
carries `was:[ <old UID>, ... ]`, so a service that was not connected can move its rows the next time
the user arrives.

## Example code below


These minimal fragments might be things supplied.  Each implementation of a service refines this more, the last pass has a client login.js and a server login.mjs that export just 1 or 2 things each.

### Service

A service which wants to have logins, would use the `@d3x0r/user-database-remote` package.

``` js

import {UserDbRemote} from "@d3x0r/user-database-remote";
UserDbRemote.import = Import;      
UserDbRemote.on( "expect", expect );
  
function Import(a) { return import(a)} 
let  loginServer;
openLoginServer(); // must only be called once...

function openLoginServer() {
	loginServer = null;
	setTimeout( ()=>initServer( loginServer = UserDbRemote.open() ), 5000 );

	function initServer( loginServer ) {
		loginServer.on( "close", openLoginServer );
	}
}


const connections = new Map();

class User extends StoredObject {
	name=null;
	
	constructor() {
	}
	set( uid, name ) {
		this.store();
	}
}

function expect( msg ) {
	console.log( "Told to expect a user: does this result with my own unique ID?", msg );

	const id = sack.Id();
	const user = msg;
	connections.set( id, user );
	// lookup my own user ? Prepare with right object?
	// connections.set( msg.something, msg ) ;	
	console.log( "expected user:", id );
	return id;
}


```

### Served Client

The client side also needs some support code for logins.

THis method has the issue that it creates a new login form every time it connects, and potentially leaves said login form linked into the display HTML graph; although not visible.


``` js
const domain = "d3x0r.org"; // some application domain we want to log into.
const service = "flatland"; // some service within the domain we'd like to talk to.

import {popups} from "@d3x0r/popups/popups.mjs" // some UI utility... this sample uses this.

//import {connection,Alert,openSocket} from "/login/webSocketClient.js";
const wsc = await import( "https://d3x0r.org:8089/ui/login/webSocketClient.js" ).then( (module)=>{
	beginLogin( module.openSocket, module.connection );
	return module;
} ).catch( async ()=>{
	/*
	const alternative = await import( altURL ).then( (module)=>{
		beginLogin( module.openSocket, module.connection );
		return module;
	}
	return alternative;
	*/
} );


function beginLogin( openSocket, connection ) {
	openSocket = openSocket || wsc.openSocket;
	connection = connection || wsc.connection;
	openSocket().then( (socket)=>{
		console.log( "Open socket finally happened?", socket );
		connection.loginForm = popups.makeLoginForm( (conn)=>{
			// this is 'login success'.  This is called once a successful account token has been established.
			
			// the first callback is the connection that the popup form is going to be using
			// connection looks like a websocket, with extra methods.
				//console.log( "login socket initialized...", conn );
			// request service and domain
        			conn.request( domain, service ).then( (token)=>{
					// this token is an object containing address and unique identifier (expect() result)
					console.log( "flatland request:", token );
				        l.login = token; // this is 'connection' also.


					// connect to the service...
					openGameSocket( token.svc.key );

					// the default login form doesn't hide itself on completion; just its content
					connection.loginForm.hide();
				} );
			}
			, {wsLoginClient:connection ,
				useForm: "https://d3x0r.org:8089/ui/login/loginForm.html",
				parent: app || document.getElementById( "app" ) || null
			} );
		return socket;
	} );

}

```

