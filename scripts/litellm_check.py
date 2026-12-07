#!/usr/bin/env python3
# Shows how a LiteLLM sees your API key and your sign-in token, with slop out of the picture, so a refused
# sign-in ("invalid user") can be shown to whoever runs LiteLLM. Python's standard library only; nothing to
# install. Development only; never deployed. Run it and it asks for what it needs:
#   LiteLLM URL  required, e.g. https://llm.example.com
#   API key      optional, a working sk- key (typed hidden)
#   token        optional, the sign-in token slop sends, read from the clipboard after copying it in slop's
#                browser console: copy(JSON.parse(sessionStorage['oidc-tokens']).access_token)
# LITELLM_URL, API_KEY and TOKEN in the environment skip their questions. Never on the command line, so they
# stay out of the shell history. The key and the token themselves are never printed.
import base64
import getpass
import json
import os
import shutil
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

COPY_TOKEN = "copy(JSON.parse(sessionStorage['oidc-tokens']).access_token)"
# Python on a Mac doesn't read the keychain, where a company CA is usually installed.
MAC_KEYCHAINS = '/Library/Keychains/System.keychain /System/Library/Keychains/SystemRootCertificates.keychain'

# ---- inputs ----

base = os.environ.get('LITELLM_URL', '').strip()
if not base:
    base = input('LiteLLM URL (e.g. https://llm.example.com): ').strip()
base = base.rstrip('/')
if not base:
    sys.exit('A LiteLLM URL is needed.')

key = os.environ.get('API_KEY', '').strip()
if not key:
    key = getpass.getpass('API key (hidden; Enter to skip): ').strip()

token = os.environ.get('TOKEN', '').strip()
if not token:
    print(f'Token: in slop\'s browser console, signed in, run {COPY_TOKEN}')
    answer = input('Then press Enter to read it from the clipboard, or type skip: ').strip()
    # A token is often longer than a Mac terminal lets you paste into one line (1024 characters),
    # so it comes from the clipboard rather than being pasted here.
    if answer.lower() != 'skip':
        if shutil.which('pbpaste'):
            token = subprocess.run(['pbpaste'], capture_output=True, text=True).stdout.strip()
        else:
            token = getpass.getpass('No pbpaste here (not a Mac), so paste the token (hidden): ').strip()
        if not token:
            sys.exit('The clipboard is empty. Copy the token in slop\'s console, then run this again.')
print()

# Claims that say who the token is for, which LiteLLM's JWT settings map to a user, team or org.
IDENTITY_CLAIMS = [
    'oid',
    'sub',
    'upn',
    'preferred_username',
    'email',
    'unique_name',
    'azp',
    'appid',
]
SHOWN_CLAIMS = [
    'iss',
    'aud',
    'scp',
    'roles',
    'ver',
    'tid',
] + IDENTITY_CLAIMS


# ---- helpers ----

def hide_secrets(text):
    # An error body could echo what was sent, so the key and token never reach the screen.
    for secret in [key, token]:
        if secret:
            text = text.replace(secret, '<hidden>')
    return text


def get(path, bearer=None):
    request = urllib.request.Request(base + path)
    if bearer:
        request.add_header('Authorization', 'Bearer ' + bearer)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, response.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode('utf-8', 'replace')
    except urllib.error.URLError as error:
        message = f'could not connect: {error.reason}'
        # A company CA that Python doesn't trust shows up here; SSL_CERT_FILE points Python at it.
        if isinstance(error.reason, ssl.SSLCertVerificationError):
            message += '\n    Python doesn\'t trust its certificate. On a Mac, export the keychain\'s certificates:'
            message += f'\n    security find-certificate -a -p {MAC_KEYCHAINS} > /tmp/ca.pem'
            message += '\n    SSL_CERT_FILE=/tmp/ca.pem python3 scripts/litellm_check.py'
        return 'no answer', message


def as_json(body):
    try:
        return json.loads(body)
    except ValueError:
        return None


def show(label, value):
    if value is None or value == '':
        return
    if isinstance(value, (list, dict)):
        value = json.dumps(value)
    print(f'  {label}: {value}')


def show_models(status, body):
    data = as_json(body)
    if status == 200 and isinstance(data, dict) and isinstance(data.get('data'), list):
        names = [model.get('id') for model in data['data'] if isinstance(model, dict)]
        print(f'  /v1/models: {status}, {len(names)} models')
        for name in names[:5]:
            print(f'    {name}')
        if len(names) > 5:
            print(f'    … and {len(names) - 5} more')
        return
    print(f'  /v1/models: {status}')
    print('  LiteLLM said:')
    print('    ' + hide_secrets(body.strip() or '(empty body)'))


def decode_jwt(raw):
    parts = raw.split('.')
    if len(parts) != 3:
        return None, None
    decoded = []
    for part in parts[:2]:
        padded = part + '=' * (-len(part) % 4)
        try:
            decoded.append(json.loads(base64.urlsafe_b64decode(padded)))
        except ValueError:
            return None, None
    return decoded[0], decoded[1]


# ---- LiteLLM itself ----

print(f'LiteLLM at {base}')
status, body = get('/health/readiness')
print(f'  /health/readiness: {status}')
if status == 'no answer':
    sys.exit('    ' + body)
health = as_json(body)
if isinstance(health, dict):
    for field in ['status', 'db', 'litellm_version']:
        show(field, health.get(field))
else:
    print('    ' + body.strip()[:300])

# ---- the API key ----

key_user = None
key_email = None
if key:
    print()
    print('API key')
    # With no key= parameter, /key/info describes the key in the Authorization header.
    status, body = get('/key/info', key)
    print(f'  /key/info: {status}')
    found = as_json(body)
    if status == 200 and isinstance(found, dict) and isinstance(found.get('info'), dict):
        info = found['info']
        for field in ['user_id', 'team_id', 'organization_id', 'key_alias', 'key_name', 'status', 'expires']:
            show(field, info.get(field))
        key_user = info.get('user_id')
    else:
        print('    ' + hide_secrets(body.strip()))
    if key_user:
        query = urllib.parse.urlencode({'user_id': key_user})
        status, body = get('/user/info?' + query, key)
        print(f'  /user/info: {status}')
        found = as_json(body)
        if status == 200 and isinstance(found, dict) and isinstance(found.get('user_info'), dict):
            user = found['user_info']
            for field in ['user_email', 'user_role', 'teams']:
                show(field, user.get(field))
            key_email = user.get('user_email')
        else:
            print('    ' + hide_secrets(body.strip()))
    show_models(*get('/v1/models', key))

# ---- the sign-in token ----

claims = {}
if token:
    print()
    print('Sign-in token')
    header, claims = decode_jwt(token)
    if claims is None:
        print('  not a JWT (it should be three parts separated by dots); was the whole token copied?')
        claims = {}
    else:
        show('alg', header.get('alg'))
        show('kid', header.get('kid'))
        for claim in SHOWN_CLAIMS:
            show(claim, claims.get(claim))
        expires = claims.get('exp')
        if isinstance(expires, (int, float)):
            left = int(expires - time.time())
            when = time.strftime('%Y-%m-%d %H:%M:%S %Z', time.localtime(expires))
            if left > 0:
                print(f'  exp: {when} (in {left // 60} min)')
            else:
                print(f'  exp: {when} (EXPIRED {-left // 60} min ago; sign in again in slop and copy a new one)')
    show_models(*get('/v1/models', token))

# ---- key and token side by side ----

if key and token:
    print()
    print('Key user vs token')
    matches = []
    for claim in IDENTITY_CLAIMS:
        value = claims.get(claim)
        if not isinstance(value, str):
            continue
        for label, known in [('user_id', key_user), ('user_email', key_email)]:
            if known and value == known:
                matches.append(f'{claim} = key {label}')
            elif known and value.lower() == known.lower():
                # LiteLLM looks a user up by its exact id, so a match that ignores case may still be no match.
                matches.append(f'{claim} = key {label}, but only ignoring case ({value} vs {known})')
    if matches:
        for match in matches:
            print(f'  match: {match}')
    else:
        print(f'  no token claim matches the key\'s user_id ({key_user}) or user_email ({key_email})')
