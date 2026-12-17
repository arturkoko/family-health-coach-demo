"""Run from an allowed Tailscale device, with a synthetic JPEG test label if desired."""

import argparse
import base64
import json
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

DAY = '2020-01-02'
METRICS = ('energy_kcal', 'protein_g', 'carbs_g', 'fat_g')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('origin')
    parser.add_argument('--photo', type=Path)
    parser.add_argument('--profile', choices=('Profil A', 'Profil B'), default='Profil A')
    args = parser.parse_args()
    origin = args.origin.rstrip('/')
    if urlsplit(origin).scheme != 'https' or not urlsplit(origin).hostname.endswith('.ts.net'):
        parser.error('Eine private Tailscale-HTTPS-Adresse ist erforderlich.')

    with tempfile.TemporaryDirectory(prefix='coach-smoke-') as scratch:
        cookies = Path(scratch) / 'cookies'
        cookies.touch(mode=0o600)
        revision = None

        def api(path, body=None, method='GET', key=None, expected=200):
            command = ['curl', '--silent', '--show-error', '--max-time', '65', '--write-out', '\n%{http_code}',
                       '--cookie', str(cookies), '--cookie-jar', str(cookies), '--request', method,
                       origin + path]
            if body is not None:
                command += ['-H', 'Content-Type: application/json', '-H', 'Origin: ' + origin,
                            '-H', 'X-Context-Revision: ' + str(revision), '-H', 'Idempotency-Key: ' + (key or str(uuid4())),
                            '--data-binary', '@-']
            result = subprocess.run(command, input=json.dumps(body), capture_output=True, text=True, check=True)
            content, _, status = result.stdout.rpartition('\n')
            if int(status) != expected:
                raise RuntimeError(f'{path}: HTTP {status}, expected {expected}')
            return json.loads(content) if content.startswith('{') else content

        api('/api/v1/today', expected=401)
        status = api('/api/v1/session/status')
        assert [profile['name'] for profile in status['profiles']] == ['Profil A', 'Profil B']
        target = next(profile['id'] for profile in status['profiles'] if profile['name'] == args.profile)
        revision = status['active']['revision']
        if status['active']['active_profile_id'] != target:
            api('/api/v1/session/active-profile', {'profileId': target, 'revision': revision}, 'POST')
            status = api('/api/v1/session/status')
            revision = status['active']['revision']
        assert status['active']['active_profile_id'] == target
        api('/api/auth/sign-in/email', {}, 'POST', expected=404)
        recorded = []

        def send(input):
            key = str(uuid4())
            result = api('/api/v1/meal-chat', input, 'POST', key)
            if result['status'] == 'booked':
                recorded.append(result)
            assert result == api('/api/v1/meal-chat', input, 'POST', key)
            return result

        try:
            test = send({'day': DAY, 'conversation': str(uuid4()), 'history': [],
                         'text': 'Ich habe eine Portion synthetischen Testjoghurt FHC-Probe gegessen. '
                                 'Die gesamte Portion enthält laut Etikett genau 117 kcal, 7 g Protein, '
                                 '11 g Kohlenhydrate und 5 g Fett.'})
            assert test['status'] == 'booked', test['status']
            assert tuple(test['nutrition'][key] for key in METRICS) == (117, 7, 11, 5)
            if args.photo:
                payload = 'data:image/jpeg;base64,' + base64.b64encode(args.photo.read_bytes()).decode()
                photo = send({'day': DAY, 'conversation': str(uuid4()), 'history': [],
                              'text': 'Ich habe genau einen ganzen Becher gegessen. Werte stehen auf dem Becheretikett.',
                              'photo': payload})
                assert photo['status'] == 'booked', photo['status']
                assert tuple(photo['nutrition'][key] for key in METRICS) == (183, 15, 15, 7)
            meals = api('/api/v1/today?date=' + DAY)['meals']
            for record in recorded:
                assert sum(meal['id'] == record['id'] for meal in meals) == 1
        finally:
            for record in recorded:
                api('/api/v1/meals/' + record['id'], {'revision': record['revision']}, 'DELETE')
            active = {meal['id'] for meal in api('/api/v1/today?date=' + DAY)['meals']}
            assert not any(record['id'] in active for record in recorded)
        print(json.dumps({'passwordless': True, 'day': DAY, 'profile': args.profile,
                          'booked_once_then_canceled': [record['id'] for record in recorded]}))


if __name__ == '__main__':
    main()
