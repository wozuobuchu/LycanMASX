#pragma once

#include "turn_state.hpp"
#include <span>

namespace game_logic {
    struct Game;

    struct DawnPlan {
        std::vector<DeathSource> hits;
        std::vector<std::shared_ptr<SkillState>> spent_shields;
        std::vector<std::shared_ptr<SkillState>> spent_substitutes;
    };

    // Earlier decisions in an uncommitted plan, never fed back into the live roster.
    struct DeathPreview {
        SeatTargets eliminated;
        SeatTargets delayed;
        std::vector<std::shared_ptr<SkillState>> spent;
    };

    enum class PreventionKind { lethal,
                                blocked,
                                passive,
                                transfer,
                                SIZE };
    struct Prevention {
        PreventionKind kind = PreventionKind::lethal;
        std::shared_ptr<SkillState> passive;
        const Link* substitute{};
    };

    /** @brief Read-only settlement rules. All returned links refer to the current synchronous operation. */
    class DeathRules {
    public:
        /** @brief Bind to the worker's current match. @param game Match to inspect. */
        explicit DeathRules(const Game& game) noexcept : g(game) {}

        /** @brief Merge simultaneous night wounds, keeping the earliest effective position.
         * @param hits Protected sources in rule order. @return One night candidate per seat and every independent day hit. */
        static std::vector<DeathSource> merge_direct(std::span<const DeathSource> hits);
        /** @brief Incorporate a later night follow into an actual death without moving it.
         * @param record Already confirmed death. @param follow Unblocked follow at the same seat. */
        static void merge_follow(DeathRecord& record, const DeathSource& follow);
        /** @brief Determine response eligibility before checking the instance budget.
         * @param record Final death. @param id Owned skill. @return True for a death response allowed by this cause. */
        static bool offers(const DeathRecord& record, SkillId id);
        /** @brief Check shooting rights. @param record Final cause and suppression. @return Whether a gun may be offered. */
        static bool allows_gun(const DeathRecord& record);
        /** @brief Determine the words policy. @param death Final cause. @param night Current round. @return Whether a speech is due. */
        static bool last_words(const DeathSource& death, std::uint16_t night);
        /** @brief Build the defense snapshot before loans return. @param seat Defender. @return This night's protections. */
        NightProtection protection(SeatId seat) const;
        /** @brief Order effective wounds in place. @param hits Wounds before rescue. */
        void sort_night_hits(std::vector<DeathSource>& hits) const;
        /** @brief Calculate shields and transfers without charging their owners. @return Effective sources and consumed budgets. */
        DawnPlan dawn_plan() const;
        /** @brief Preview actual elimination before departure. @param seat Departing player. @return Its earlier lethal source, if any. */
        std::optional<DeathSource> pending_lethal_source(SeatId seat) const;
        /** @brief Choose a single defense. @param death Candidate. @param preview Optional simulated consumptions. @return Required prevention or a lethal result. */
        Prevention prevention_for(const DeathSource& death, const DeathPreview* preview = nullptr) const;
        /** @brief Find an eligible charm. @param link Established link. @param preview Optional prior simulated effects. @return Chargeable instance or empty. */
        std::shared_ptr<SkillState> replacement_skill(const Link& link, const DeathPreview* preview = nullptr) const;
        /** @brief Follow this night's transfer chain. @param hit Effective wound. @param spent Budgets reserved by this pass.
         * @return Final wound or empty when the substitute is protected. */
        std::optional<DeathSource> redirect(DeathSource hit, std::vector<std::shared_ptr<SkillState>>& spent) const;
        /** @brief Test whether succession depends on an unresolved earlier death.
         * @param seat Starting seat. @param order Candidate order. @param include_idols Include the idol chain. @return True if settlement must wait. */
        bool awaits_earlier_death(SeatId seat, std::uint64_t order, bool include_idols = true) const;

    private:
        const Game& g;
        bool can_replace(const DawnReplacement& link) const;
        std::optional<DeathSource> transfer(const DeathSource& hit, const DawnReplacement& link) const;
    };
} // namespace game_logic
