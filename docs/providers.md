# Model providers

Connect a hosted provider, a subscription, or your own server. [All docs](README.md)

You connect the first provider during setup. To add more, open **Settings → Providers**, select **Add**, enter the details, and save. **Test** checks the connection.

Each agent has its own provider and model, so one team can mix them. Set them when you create an agent, or edit the agent under **Settings → Agents & Roles**. In an agent's chat, the **•••** menu changes them too.

## Choose a model

Type in the model field to search the provider's full list. OpenRouter, for example, lists several hundred models. Where the provider reports them, each model shows its context size, its price, and a warning if it cannot use tools. Agents need a model that can use tools.

You can also type a model ID that is not in the list. If the provider cannot be reached, Ujima shows a short built-in list.

## Hosted providers

Anthropic, OpenAI, Google, OpenRouter, Mistral, DeepSeek, xAI, Kimi, and z.ai connect with an API key.

OpenRouter is one account for the models of many makers. Choose **Sign in with OpenRouter** and approve the access there, and Ujima gets its key without copying. The button needs the web UI at `localhost` or over HTTPS.

Keys go to the local API and are saved on your computer. Ujima does not read `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` from the environment. See [Where secrets are stored](security.md#where-secrets-are-stored).

## Subscriptions

- **ChatGPT:** sign in with the Codex CLI on the same computer. Ujima uses that login.
- **Claude:** install [Claude Code](https://code.claude.com/docs) and run `claude auth login` on the same computer. Ujima runs that program and does not include a copy.

Then choose the subscription under **Connection** when you add the provider.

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
