import { isExitPhrase, isMicOffPhrase, isWelcomePhrase } from './voice-controller';

describe('isExitPhrase', () => {
  it('ends the session on "exit", "bye" and the like, with fillers around them', () => {
    for (const text of [
      'Exit',
      'Okay exit',
      'Bye EVA!',
      'That’s all, thanks.',
      'goodbye',
      'Go to sleep',
      'bas karo',
      'stop',
      'No thank you',
      'Nahi, bas bye, exit',
      'नहीं, बस बाय',
      'Okay bye then',
      'That’s it, bye',
    ])
      expect(isExitPhrase(text), text).toBe(true);
  });

  it('keeps going when there is more to say', () => {
    for (const text of [
      'Exit the meeting at 5',
      'Stop the reminder for tomorrow',
      'Thank you',
      'What is my leave balance?',
      'Sure exit now don’t repeat that',
    ])
      expect(isExitPhrase(text), text).toBe(false);
  });
});

describe('isMicOffPhrase', () => {
  it('turns the microphone off on "mic off", "turn off the microphone" and the like', () => {
    for (const text of [
      'Mic off',
      'Okay EVA, turn off the mic please',
      'Turn off the microphone.',
      'mute',
      'Hey Eva mute yourself',
      'switch off the mic',
      'don’t listen',
      'mic band karo',
    ])
      expect(isMicOffPhrase(text), text).toBe(true);
  });

  it('leaves other requests alone', () => {
    for (const text of [
      'turn off the lights',
      'mute the meeting reminder',
      'what is my mic setting',
      'stop listening', // ends the session; the microphone stays on
    ])
      expect(isMicOffPhrase(text), text).toBe(false);
  });
});

describe('isWelcomePhrase', () => {
  it('welcomes the team on "let’s welcome our team" and the like', () => {
    for (const text of [
      'Let’s welcome our team',
      'lets welcome our team',
      'Please welcome everyone',
      'say hello to our guests',
      'greet the clients',
    ])
      expect(isWelcomePhrase(text), text).toBe(true);
  });

  it('leaves other requests to the assistant', () => {
    for (const text of [
      'draft a welcome email for the new joiner and send it to the whole team by friday',
      'what is on my plate this week',
      'welcome',
    ])
      expect(isWelcomePhrase(text), text).toBe(false);
  });
});
