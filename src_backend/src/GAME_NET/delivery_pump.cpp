#include "io_loop.hpp"
namespace game_net::io {
    using namespace game_def;
    namespace {
        constexpr std::size_t DELIVERIES_PER_CONNECTION = 16;
        constexpr std::size_t DELIVERIES_PER_POLL = 256;
        constexpr auto CLOSE_GRACE_PERIOD = std::chrono::seconds{2};

        // Sole consumer for this endpoint. Terminal messages may target an already replaced generation.
        void send_batch(const drogon::WebSocketConnectionPtr& transport, const std::shared_ptr<UserConnection>& state, std::size_t& budget) {
            auto& cursor = state->output;
            std::size_t bytes = 0;
            constexpr auto BYTE_BUDGET = 4 * MAX_MESSAGE_BYTES;
            for (std::size_t i = 0; i < DELIVERIES_PER_CONNECTION && budget && bytes <= BYTE_BUDGET - MAX_MESSAGE_BYTES && !state->endpoint->outbox_closed(); ++i) {
                if (!cursor.frames) {
                    Delivery delivery;
                    constexpr std::size_t GROUPS_BEFORE_AUTOMATIC = 8;
                    const bool automatic = state->ordinary_groups >= GROUPS_BEFORE_AUTOMATIC && state->take_automatic(delivery);
                    if (!automatic && state->endpoint->try_pop_delivery(delivery))
                        ++state->ordinary_groups;
                    else if (!automatic && (state->endpoint->outbox_closed() || !state->take_automatic(delivery)))
                        break;
                    if (!state->apply(delivery)) continue;
                    if (!delivery.frames) {
                        bytes += delivery.payload().size();
                        --budget;
                        transport->send(delivery.payload());
                        if (delivery.close) {
                            state->disconnect();
                            transport->shutdown(drogon::CloseCode::kNormalClosure);
                            return;
                        }
                        continue;
                    }
                    cursor.frames = std::move(delivery.frames);
                    cursor.member = delivery.membership;
                    cursor.credit = std::move(delivery.credit);
                }
                if (cursor.member != state->membership || !cursor.member || !is_current(cursor.member->session, state->endpoint) ||
                    cursor.member->state.load(std::memory_order_relaxed) != MembershipState::joined) {
                    cursor = {};
                    continue;
                }
                const auto single_bytes = cursor.frames->at(cursor.index)->bytes;
                const auto page = cursor.next();
                bytes += page->size();
                --budget;
                transport->send(*page);
                if (single_bytes <= MAX_MESSAGE_BYTES) cursor.credit.release(single_bytes);
                if (cursor.frames && cursor.index == cursor.frames->size()) cursor = {};
            }
            if (!state->endpoint->outbox_closed()) return;
            // Overflow is sticky, including when the global send budget has been exhausted.
            state->disconnect();
            close_transport(transport);
        }

    } // namespace
    void poll_deliveries(IoLoopState& io) {
        if (stopping.load(std::memory_order_relaxed)) return;
        std::size_t budget = DELIVERIES_PER_POLL;
        auto next = io.connections.upper_bound(io.last_inspected);
        constexpr std::size_t CONNECTIONS_PER_POLL = 256;
        for (auto remaining = std::min(io.connections.size(), CONNECTIONS_PER_POLL); remaining > 0 && budget; --remaining) {
            if (next == io.connections.end()) next = io.connections.begin();
            auto current = next++;
            io.last_inspected = current->first;
            const auto transport = current->second.lock();
            if (transport && !transport->disconnected()) {
                const auto state = transport->getContext<UserConnection>();
                if (state && state->connection_id == current->first) {
                    // Trantor reports neither connected nor disconnected while waiting for peer FIN.
                    // Keep the weak registration through that interval, including framework-initiated shutdowns.
                    if (!state->shutdown_started && !transport->connected()) state->disconnect();
                    if (state->shutdown_started) {
                        if (Clock::now() - *state->shutdown_started >= CLOSE_GRACE_PERIOD) close_transport(transport);
                    } else {
                        try {
                            send_batch(transport, state, budget);
                        } catch (...) {
                            state->disconnect();
                            close_transport(transport);
                        }
                    }
                    if (!transport->disconnected()) continue;
                }
            }
            io.connections.erase(current);
        }
    }

} // namespace game_net::io
