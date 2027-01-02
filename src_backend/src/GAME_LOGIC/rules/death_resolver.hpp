#pragma once

#include "death_rules.hpp"

namespace game_logic {
    /** @brief Short-lived executor. All durable progress belongs to the game, including across decision windows. */
    class DeathResolver {
    public:
        /** @brief Bind to the current worker. @param game Running match. */
        explicit DeathResolver(Game& game) noexcept;
        /** @brief Capture the pre-batch roster once, even when multiple actions share a batch. */
        void begin();
        /** @brief Freeze this night's defenses and reserve effective hits before returning borrowed skills. */
        void freeze_night();
        /** @brief Mark the provisional roster for an election or postponed dawn without spending resources. */
        void prepare_dawn();
        /** @brief Remove an eligible pack wound. @param target Chosen seat. @return True only on a successful rescue. */
        bool rescue(SeatId target);
        /** @brief Commit a departure and remove the seat's unresolved effects. @param seat Leaving participant. */
        void depart(SeatId seat);
        /** @brief Stage an effective hit for dawn. @param hit Direct night wound or delayed daytime action. */
        void reserve(DeathSource hit);
        /** @brief Resolve one accepted lethal attempt. @param hit Source with an optional inherited position. */
        void submit(DeathSource hit);
        /** @brief Apply remaining dawn effects and sample the bear's ring after follows. */
        void commit_dawn();
        /** @brief Settle already determined public death links before opening a deferred rescue window. */
        void settle_public_follows();
        /** @brief Finish public links and due delays before determining each new victim's obligations. */
        void settle_pending();
        /** @brief Check for an interrupted public speech. @return True when dawn must await alchemy. */
        bool should_resume_speech() const;
        /** @brief Open the next usable death skill. @return True when waiting for a response. */
        bool offer_death_skill();
        /** @brief Judge once per change to the roster. @return True if the game ended. */
        bool resolve_victory();
        /** @brief Offer a still-held badge. @return True when waiting for the owner. */
        bool offer_badge();
        /** @brief Offer a final speech. @return True when waiting for the speaker. */
        bool offer_last_words();

    private:
        Game& g;
        DeathBatch& batch;
        DeathRules rules;

        void mark_pending(std::span<const DeathSource> hits);
        DeathSource ordered(DeathSource hit);
        void announce(SeatId seat);
        bool defer(const DeathSource& hit);
        void confirm(const DeathSource& hit);
        void inherit(SeatId heir, const DeathSource& death);
        void expand_links(const DeathSource& death, bool cause_pending = false);
        void drain_follows();
        void trigger_substitute(const Link& link);
        void expire_day_delays();
        void schedule_responses();
        void schedule_skills(const DeathRecord& record);
    };
} // namespace game_logic
