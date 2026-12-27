# Model providers

Connect a hosted provider, a subscription, or your own server. [All docs](README.md)

You connect the first provider during setup. To add more, open **Settings → Providers**, select **Add**, enter the details, and save. **Test** checks the connection.

Each agent has its own provider and model, so one team can mix them. Set them when you create an agent, or edit the agent under **Settings → Team**. In an agent's chat, the **•••** menu changes them too.

## Choose a model

Type in the model field to search the provider's full list. OpenRouter, for example, lists several hundred models. Where the provider reports them, each model shows its context size, its price, and a warning if it cannot use tools. Agents need a model that can use tools.

You can also type a model ID that is not in the list. If the provider cannot be reached, Ujima shows a short built-in list.

## Hosted providers

Anthropic, OpenAI, Google, Meta, Mistral, DeepSeek, xAI, Kimi, and z.ai connect with an API key.

The Muse models of Meta always think. The lowest effort is **Low**. Create the key at [dev.meta.ai](https://dev.meta.ai). A Muse Code subscription works only in Muse Code, not here.

Keys go to the local API and are saved on your computer. Ujima does not read `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from the environment. See [Where secrets are stored](security.md#where-secrets-are-stored).

## One account for many makers

These services have models of Anthropic, OpenAI, Google, and many others behind one account and one key.

| Service | Good to know |
|---------|--------------|
| OpenRouter | Choose **Sign in with OpenRouter** and approve the access there. Ujima gets its key without copying. The button needs the web UI at `localhost` or over HTTPS. |
| [Vercel AI Gateway](https://vercel.com/docs/ai-gateway) | The free monthly credit pays only for some models. |
| [Requesty](https://docs.requesty.ai) | If your organization approves models there, the list shows only those. |
| [Kilo](https://kilo.ai/docs/gateway) | A key ends after 90 days unless you choose another time, up to a year. |
| [Poe](https://creator.poe.com/docs/external-applications/openai-compatible-api) | The points of a Poe subscription also pay for agents. |
| [Eden AI](https://www.edenai.co/docs) | The model list is the largest one and takes the longest to load. |

**Get a key** next to the key field opens the right page. These services use the reasoning effort that each model has by default. On a slow connection, the lists of Requesty and Eden AI may not load in time. The model field then suggests a few models, and you can type the name of any other.

## Subscriptions

- **ChatGPT:** choose **OpenAI**, then **Sign in with ChatGPT**. If you already use Codex on this computer, you can use that account instead. When connecting remotely, copy the code and follow the link to ChatGPT. Ujima stores new sign-ins separately from the Codex CLI. To use an OpenAI API key, choose **API key**.
- **Claude:** install [Claude Code](https://code.claude.com/docs) and run `claude auth login` on the same computer. Ujima runs that program and does not include a copy. On a computer without a browser, run `claude setup-token` and start Ujima with the token in `CLAUDE_CODE_OAUTH_TOKEN`. An `ANTHROPIC_API_KEY` in the environment is not used here, so a run never moves from the subscription to paid API use.

Then choose the subscription under **Connection** when you add the provider. **Test** under **Settings → Providers** shows if the sign-in still works. For Claude it asks for one short answer, which uses very little of the plan.

## Ollama

1. Install [Ollama](https://ollama.com/download), start it, and pull a model:

   ```bash
   ollama serve
   ollama pull qwen2.5:0.5b   # in a second terminal
   ```

2. In **Settings → Providers → Add**, choose **Ollama** and enter:
   - **API key:** leave it empty.
   - **Base URL:** `http://127.0.0.1:11434/v1`
3. Select **Test**. It reports "Connected".
4. Edit an agent, set **LLM provider** to Ollama, and pick one of the models you pulled.

## vLLM and other OpenAI-compatible servers

Use the **Ollama** provider type for any server with an OpenAI-compatible API, including vLLM, LM Studio, and llama.cpp.

```bash
vllm serve <model> --served-model-name <short-name> --api-key <token> --host 127.0.0.1 --port 8000
```

- **API key:** the token you passed to the server, or empty if it has none
- **Base URL:** `http://127.0.0.1:8000/v1`

The served model name appears in the model list if the server provides `/v1/models`. If it does not, type the name.

## Fallback model

Agents can switch to a second provider while their own is down or limits requests. Edit a provider under **Settings → Providers** and fill in **Fallback model**. One provider can be the fallback.

The agent uses it for the rest of that reply, and the conversation shows a notice. Summaries and automatic reviews use it too. Your messages then go to the fallback provider. A wrong API key or a rejected request does not start the fallback.
