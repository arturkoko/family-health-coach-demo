import base64
import hashlib
import hmac
import json
import threading
import time
import unittest
from unittest.mock import patch

from coach_bridge import (
    RequestRejected, Router, coach_system_prompt, native_route_for_actor, native_routes, read_training_skill,
)


class NativeProfileRouting(unittest.TestCase):
    def setUp(self):
        self.env = {
            'HERMES_NATIVE_ORIGIN': 'http://127.0.0.1:8642',
            'COACH_PROFILE_A_ID': 'profile-a-fixture',
            'HERMES_PROFILE_A_KEY': 'profile-a-test-key',
        }
        self.profile_a = {'slot': 1, 'actor_profile_id': 'profile-a-fixture'}
        self.profile_b = {'slot': 2, 'actor_profile_id': 'profile-b-fixture'}

    def test_first_profile_works_before_second_profile_is_configured(self):
        routes = native_routes(self.env)
        self.assertEqual(native_route_for_actor(routes, self.profile_a).name, 'profile-a')
        with self.assertRaises(RequestRejected):
            native_route_for_actor(routes, self.profile_b)

    def test_second_profile_uses_its_own_route_and_key(self):
        routes = native_routes(dict(self.env, COACH_PROFILE_B_ID='profile-b-fixture',
                                    HERMES_PROFILE_B_KEY='profile-b-test-key',
                                    HERMES_PROFILE_B_NAME='second-coach',
                                    HERMES_PROFILE_B_PROVIDER='openrouter'))
        route = native_route_for_actor(routes, self.profile_b)
        self.assertEqual(route.profile_url, 'http://127.0.0.1:8642/p/second-coach')
        self.assertEqual(route.key, 'profile-b-test-key')
        self.assertEqual(route.provider, 'openrouter')
        with self.assertRaises(RequestRejected):
            native_route_for_actor(routes, dict(self.profile_b, slot=1))

    def test_a_reused_native_key_fails_configuration(self):
        with self.assertRaises(ValueError):
            native_routes(dict(self.env, COACH_PROFILE_B_ID='profile-b-fixture',
                               HERMES_PROFILE_B_KEY='profile-a-test-key'))


class TrainingSkill(unittest.TestCase):
    def test_training_skill_is_loaded_for_the_assessment_and_training_chat(self):
        skill = read_training_skill()
        self.assertIn('Dreimal zwölf', skill)
        self.assertNotIn('name: family-training-coach', skill)
        for scope in ('assessment', 'training_chat'):
            with self.subTest(scope=scope):
                prompt = coach_system_prompt('Verbindliches Antwortschema', scope, skill)
                self.assertTrue(prompt.startswith('Verbindliches Antwortschema'))
                self.assertIn(skill, prompt)

    def test_meal_and_evening_keep_their_own_instructions(self):
        for scope in ('meal', 'evening'):
            with self.subTest(scope=scope):
                self.assertEqual(coach_system_prompt('App-Anweisung', scope, 'Trainingsregeln'), 'App-Anweisung\n')


class VoiceRouting(unittest.TestCase):
    def setUp(self):
        self.router = Router.__new__(Router)
        self.router.routing_key = 'test-routing-key'
        self.router.voice_key = 'test-openrouter-key'
        self.router.hermes = object()
        self.router.slots = threading.BoundedSemaphore(2)
        self.actor_id = '10000000-0000-4000-8000-000000000001'
        self.router.native_routes = native_routes({
            'HERMES_NATIVE_ORIGIN': 'http://127.0.0.1:8642',
            'COACH_PROFILE_A_ID': self.actor_id,
            'HERMES_PROFILE_A_KEY': 'profile-a-test-key',
        })

    def sign(self, feature):
        claims = {
            'actor': {'slot': 1, 'actor_profile_id': self.actor_id, 'session_id': 'synthetic'},
            'feature': feature, 'exp': int(time.time() * 1000) + 60_000,
        }
        blob = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
        mac = hmac.new(self.router.routing_key.encode(), blob.encode(), hashlib.sha256).digest()
        return blob + '.' + base64.urlsafe_b64encode(mac).decode().rstrip('=')

    @patch('coach_bridge.post_json', return_value=(200, {'text': ' Synthetische Aufnahme. '}))
    def test_voice_scope_uses_only_openrouter_and_the_recording(self, post):
        result = self.router.transcribe(self.sign('transcription'), {'format': 'mp4', 'audio': 'dGVzdA=='})
        self.assertEqual(result, {'text': 'Synthetische Aufnahme.'})
        _, url, payload, headers = post.call_args.args
        self.assertEqual(url, 'https://openrouter.ai/api/v1/audio/transcriptions')
        self.assertEqual(headers, {'Authorization': 'Bearer test-openrouter-key'})
        self.assertEqual(payload['model'], 'openai/whisper-large-v3-turbo')
        self.assertEqual(payload['input_audio'], {'data': 'dGVzdA==', 'format': 'mp4'})
        self.assertNotIn('actor', payload)

    @patch('coach_bridge.post_json')
    def test_meal_job_cannot_authorize_transcription(self, post):
        with self.assertRaises(RequestRejected):
            self.router.transcribe(self.sign('meal'), {'format': 'mp4', 'audio': 'dGVzdA=='})
        post.assert_not_called()


if __name__ == '__main__':
    unittest.main()
