#include "game_request.hpp"
#include "../GAME_DEF/choice_key.hpp"
#include "../GAME_DEF/enum_key_index.hpp"
#include "template_config.hpp"
#include <algorithm>

namespace game_net {
    using namespace game_logic;
    using game_def::Json;
    using game_def::read_id;
    using game_def::RequestPermission;
    namespace {
        enum class Action : std::uint8_t {
            spectator_chat,
            game_chat,
            template_catalog,
            get_template,
            set_template,
            sit,
            start,
            spectate,
            ready,
            unready,
            use_skill,
            vote,
            end_speech,
            pass,
            sheriff_candidacy,
            decision,
            SIZE
        };

        bool fields(const Json& data, std::initializer_list<std::string_view> allowed) {
            if (data.size() > allowed.size()) return false;
            for (auto it = data.begin(); it != data.end(); ++it)
                if (std::find(allowed.begin(), allowed.end(), it.key()) == allowed.end()) return false;
            return true;
        }
        bool integer(const Json& value, std::uint64_t maximum, std::uint64_t& result) {
            if (!value.is_number_integer() || (!value.is_number_unsigned() && value.get<std::int64_t>() < 0)) return false;
            result = value.get<std::uint64_t>();
            return result <= maximum;
        }
        bool optional_seat(const Json& data, std::string_view key, std::optional<SeatId>& result) {
            const auto found = data.find(std::string(key));
            if (found == data.end()) return false;
            if (found->is_null()) {
                result.reset();
                return true;
            }
            std::uint64_t seat{};
            if (!integer(*found, MAX_PLAYERS - 1, seat)) return false;
            result = static_cast<SeatId>(seat);
            return true;
        }
        bool read_targets(const Json& data, SeatTargets& targets, std::string_view key = "targets") {
            const auto found = data.find(std::string(key));
            if (found == data.end() || !found->is_array() || found->size() > MAX_PLAYERS) return false;
            for (const auto& value : *found) {
                std::uint64_t seat{};
                if (!integer(value, MAX_PLAYERS - 1, seat)) return false;
                targets.seats[targets.count++] = static_cast<SeatId>(seat);
            }
            return true;
        }

        struct Input {
            const Json& data;
            const RequestContext& caller;
            Json& receipt;
        };
        constexpr auto INVALID = CommandError::invalid_command;
        bool envelope(const Json& data, auto& command) {
            return read_id(data, "game_id", command.game_id) && read_id(data, "window_id", command.window_id) &&
                   read_id(data, "sequence", command.sequence);
        }
        GameRequest spectator_chat(const Input& in) {
            if (!fields(in.data, {"action", "text"}) || !in.data.contains("text") || !in.data["text"].is_string()) return INVALID;
            return SpectatorChat{in.data["text"].get_ref<const std::string&>()};
        }
        GameRequest game_chat(const Input& in) {
            const auto& data = in.data;
            if (!fields(data, {"action", "game_id", "window_id", "sequence", "text", "decision_id"}) || !data.contains("text") || !data["text"].is_string()) return INVALID;
            GameChatCommand command;
            if (!envelope(data, command)) return INVALID;
            command.actor = in.caller.actor;
            command.received_at = in.caller.received_at;
            if (data.contains("decision_id")) {
                DecisionId id{};
                if (!read_id(data, "decision_id", id)) return INVALID;
                command.decision_id = id;
            }
            command.text = data["text"].get_ref<const std::string&>();
            return command;
        }
        GameRequest get_template(const Input& in) {
            const auto& data = in.data;
            if (!fields(data, {"action", "preset"})) return INVALID;
            if (!data.contains("preset")) return GetTemplate{};
            if (!data["preset"].is_string()) return INVALID;
            const auto id = template_by_key(data["preset"].get_ref<const std::string&>());
            if (!id) return CommandError::invalid_template;
            return GetTemplate{id};
        }
        GameRequest set_template(const Input& in) {
            if (in.caller.running) return CommandError::game_running;
            if (!game_def::manages_lobby(in.caller.permission)) return CommandError::forbidden;
            ApplyTemplate apply;
            const auto error = decode_config(in.data, in.receipt, apply.definition);
            if (error != CommandError::none) return error;
            return apply;
        }
        GameRequest sit(const Input& in) {
            std::uint64_t seat{};
            if (!fields(in.data, {"action", "seat"}) || !in.data.contains("seat") || !integer(in.data["seat"], MAX_PLAYERS - 1, seat)) return INVALID;
            return Sit{static_cast<SeatId>(seat)};
        }
        GameRequest start(const Input& in) {
            const auto& data = in.data;
            if (!fields(data, {"action", "locked_role", "observed_version"})) return INVALID;
            Start result;
            if (const auto role = data.find("locked_role"); role != data.end()) {
                if (in.caller.permission != RequestPermission::ADMIN) return CommandError::forbidden;
                if (!role->is_string()) return INVALID;
                result.locked_role = role_by_key(role->get_ref<const std::string&>());
                if (!result.locked_role) return CommandError::role_not_in_deck;
            }
            if (data.contains("observed_version")) {
                if (!result.locked_role || !read_id(data, "observed_version", result.observed_version.emplace())) return INVALID;
            }
            return result;
        }
        template <auto Value>
        GameRequest simple(const Input& in) {
            if (!fields(in.data, {"action"})) return INVALID;
            return Value;
        }
        template <class T>
        CommandError simple_play(const Input& in, PlayerCommand& command) {
            if (!fields(in.data, {"action", "game_id", "window_id", "sequence"})) return INVALID;
            command.action = T{};
            return CommandError::none;
        }
        CommandError use_skill(const Input& in, PlayerCommand& command) {
            const auto& data = in.data;
            if (!fields(data, {"action", "game_id", "window_id", "sequence", "skill_instance_id", "targets", "selected_skill", "helpers", "direction"})) return INVALID;
            UseSkill use;
            if (!read_id(data, "skill_instance_id", use.instance_id.emplace()) || !read_targets(data, use.targets)) return INVALID;
            if (!in.caller.has_game) return CommandError::game_not_running;
            if (data.contains("selected_skill")) {
                if (!data["selected_skill"].is_string()) return INVALID;
                use.selected_skill = skill_by_key(data["selected_skill"].get_ref<const std::string&>());
                if (!use.selected_skill) return INVALID;
            }
            if (data.contains("helpers") && !read_targets(data, use.helpers, "helpers")) return INVALID;
            if (data.contains("direction")) {
                if (!data["direction"].is_string()) return INVALID;
                auto direction = game_def::parse_choice(data["direction"].get_ref<const std::string&>(), true);
                if (!direction) return INVALID;
                use.direction = *direction;
            }
            command.action = use;
            return CommandError::none;
        }
        CommandError vote(const Input& in, PlayerCommand& command) {
            CastVote ballot;
            if (!fields(in.data, {"action", "game_id", "window_id", "sequence", "target"}) || !optional_seat(in.data, "target", ballot.target)) return INVALID;
            command.action = ballot;
            return CommandError::none;
        }
        CommandError candidacy(const Input& in, PlayerCommand& command) {
            const auto& data = in.data;
            if (!fields(data, {"action", "game_id", "window_id", "sequence", "standing"}) || !data.contains("standing") || !data["standing"].is_boolean()) return INVALID;
            command.action = SheriffCandidacy{data["standing"].get<bool>()};
            return CommandError::none;
        }
        CommandError decision(const Input& in, PlayerCommand& command) {
            const auto& data = in.data;
            if (!fields(data, {"action", "game_id", "window_id", "sequence", "decision_id", "choice", "targets"}) || !data.contains("choice") || !data["choice"].is_string()) return INVALID;
            DecisionResponse answer;
            if (!read_id(data, "decision_id", answer.decision_id) || !read_targets(data, answer.targets)) return INVALID;
            const auto choice = game_def::parse_choice(data["choice"].get_ref<const std::string&>());
            if (!choice) return INVALID;
            answer.choice = *choice;
            command.action = answer;
            return CommandError::none;
        }
        template <auto Decode>
        GameRequest play(const Input& in) {
            PlayerCommand command;
            command.actor = in.caller.actor;
            command.received_at = in.caller.received_at;
            if (!envelope(in.data, command)) return INVALID;
            const auto error = Decode(in, command);
            if (error != CommandError::none) return error;
            return command;
        }
        struct ActionSpec {
            Action action;
            std::string_view key;
            bool selected_room;
            GameRequest (*decode)(const Input&);
        };
        constexpr auto ACTIONS = std::to_array<ActionSpec>({
            {Action::spectator_chat, "spectator_chat", false, spectator_chat},
            {Action::game_chat, "game_chat", false, game_chat},
            {Action::template_catalog, "template_catalog", true, simple<Catalog{}>},
            {Action::get_template, "get_template", true, get_template},
            {Action::set_template, "set_template", true, set_template},
            {Action::sit, "sit", false, sit},
            {Action::start, "start", true, start},
            {Action::spectate, "spectate", false, simple<Spectate{}>},
            {Action::ready, "ready", false, simple<SetReady{true}>},
            {Action::unready, "unready", false, simple<SetReady{false}>},
            {Action::use_skill, "use_skill", false, play<use_skill>},
            {Action::vote, "vote", false, play<vote>},
            {Action::end_speech, "end_speech", false, play<simple_play<EndSpeech>>},
            {Action::pass, "pass", false, play<simple_play<PassAction>>},
            {Action::sheriff_candidacy, "sheriff_candidacy", false, play<candidacy>},
            {Action::decision, "decision", false, play<decision>},
        });
        static_assert(ACTIONS.size() == static_cast<std::size_t>(Action::SIZE));
        static_assert([] {
            for (std::size_t i = 0; i < ACTIONS.size(); ++i)
                if (static_cast<std::size_t>(ACTIONS[i].action) != i || !ACTIONS[i].decode) return false;
            return true;
        }());
        constexpr game_def::EnumKeyIndex ACTION_IDS{Action::spectator_chat, ACTIONS, &ActionSpec::key};
        const ActionSpec* action_spec(const Json& data) {
            const auto it = data.find("action");
            if (it == data.end() || !it->is_string()) return nullptr;
            const auto id = ACTION_IDS.find(it->get_ref<const std::string&>());
            return id ? &ACTIONS[static_cast<std::size_t>(*id)] : nullptr;
        }
    } // namespace

    GameRequest decode_action(const Json& data, const RequestContext& context, Json& receipt) {
        const auto* spec = action_spec(data);
        if (!spec) return INVALID;
        return spec->decode({data, context, receipt});
    }
} // namespace game_net

namespace game_def {
    bool manages_selected_room(const Request& request) {
        if (request.operation == Operation::game_request) {
            const auto* spec = game_net::action_spec(request.data);
            return spec && spec->selected_room;
        }
        const auto* spec = operation_spec(request.operation);
        return spec && spec->route == Route::management;
    }
} // namespace game_def
